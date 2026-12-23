import { eq, sql } from "drizzle-orm";
import { XMLParser } from "fast-xml-parser";
import type { EInvoiceCheck, EInvoiceMessage } from "../../shared/api/documents.ts";
import { erechnungPruefungen as invoiceChecks } from "../db/schema.ts";
import type { Umgebung as DocumentEnvironment } from "../dokumente/dokumente.ts";
import { speicherbar as safeForStorage } from "../inhalt/erechnung.ts";
import { eRechnungXmlImKind as readInvoiceXmlInWorker } from "../inhalt/inhalt.ts";

/*
 * E-Rechnungen prüfen mit dem Validator der KoSIT (https://github.com/itplr-kosit/validator, docs/daemon.md) und der
 * Konfiguration für XRechnung (https://github.com/itplr-kosit/validator-configuration-xrechnung, scenarios.xml: XRechnung
 * in UBL und CII, dazu EN 16931 ohne XRechnung, also auch ZUGFeRD und Factur-X ab dem Profil EN 16931). Der Validator
 * läuft als eigener Dienst (VALIDATOR_URL, deploy/validator) und bekommt das XML im Rumpf eines POST; er antwortet mit
 * einem Prüfbericht (VARL, http://www.xoev.de/de/validator/varl/1) und dem Status 200 (annehmbar) oder 406 (nicht
 * annehmbar). Das Ergebnis ist abgeleitet wie Text und Ansicht: Es geht mit der bestätigten Löschung.
 */

/** So viele Meldungen und Zeichen je Meldung werden gespeichert; der Validator kann Hunderte liefern */
const MAX_MESSAGES = 20;
const MAX_TEXT = 300;
/** Größer liest Belegt keinen Prüfbericht; er enthält die Erklärung als HTML, bleibt aber weit darunter */
const MAX_REPORT_BYTES = 32 * 1024 * 1024;

/** Der Dienst ist gerade nicht da: nichts festhalten, im nächsten Lauf wieder (wie beim Vorschau-Dienst) */
const unavailable = (message: string) => Object.assign(new Error(message), { serviceUnavailable: true });
const isUnavailable = (err: unknown) => err instanceof Error && "serviceUnavailable" in err;
/** Ein Befund der Datei, den validateInvoices festhält: Der Validator konnte sie nicht prüfen */
const validationError = (message: string) => new Error(message);

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  htmlEntities: false,
  isArray: (name) => ["message", "validationStepResult"].includes(name),
});

type XmlNode = Record<string, unknown>;
const asNode = (k: unknown): XmlNode => (k && typeof k === "object" ? (k as XmlNode) : {});
const normalizeMessage = (t: unknown) =>
  safeForStorage(
    String(t ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  ).slice(0, MAX_TEXT);

/** Alle message-Elemente unter einem Knoten, in der Reihenfolge des Berichts */
function messagesIn(k: unknown): XmlNode[] {
  if (Array.isArray(k)) return k.flatMap(messagesIn);
  if (!k || typeof k !== "object") return [];
  return Object.entries(k as XmlNode).flatMap(([name, value]) =>
    name === "message" ? (value as XmlNode[]) : name.startsWith("@") ? [] : messagesIn(value),
  );
}

/**
 * Liest den Prüfbericht des Validators: Annahme oder Ablehnung (assessment/accept oder reject), das Szenario und die
 * Meldungen der Stufen error und warning; null, wenn es kein Bericht ist
 */
export function parseReport(xml: string): EInvoiceCheck | null {
  let root: XmlNode;
  try {
    root = parser.parse(xml) as XmlNode;
  } catch {
    return null;
  }
  const report = asNode(root.report);
  const assessment = asNode(report.assessment);
  if (!("accept" in assessment) && !("reject" in assessment)) return null;
  const scenario = asNode(asNode(report.scenarioMatched).scenario).name;
  const all = messagesIn(report.scenarioMatched).map((m) => ({
    stufe: m["@level"] === "error" ? ("fehler" as const) : m["@level"] === "warning" ? ("warnung" as const) : null,
    code: m["@code"] ? normalizeMessage(m["@code"]) : null,
    text: normalizeMessage(typeof m === "object" ? m["#text"] : m),
  }));
  const relevant = all.filter((m): m is EInvoiceMessage => m.stufe !== null);
  const noScenario = "noScenarioMatched" in report;
  return {
    gueltig: "accept" in assessment,
    szenario: typeof scenario === "string" ? normalizeMessage(scenario) : null,
    fehler: relevant.filter((m) => m.stufe === "fehler").length + (noScenario ? 1 : 0),
    warnungen: relevant.filter((m) => m.stufe === "warnung").length,
    meldungen: [
      ...(noScenario
        ? [{ stufe: "fehler" as const, code: null, text: "Kein passendes Prüfszenario: weder XRechnung noch EN 16931" }]
        : []),
      ...relevant,
    ].slice(0, MAX_MESSAGES),
  };
}

export type FetchRequest = (url: string, init: RequestInit) => Promise<Response>;

/** Der Rumpf der Antwort als Text, höchstens MAX_REPORT_BYTES Bytes; darüber bricht das Lesen ab */
async function readReportWithLimit(res: Response): Promise<string> {
  const tooLarge = () => validationError("Prüfbericht des Validators zu groß");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_REPORT_BYTES) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of res.body ?? []) {
    length += chunk.length;
    if (length > MAX_REPORT_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Schickt das XML an den Validator. Antwortet er nicht, mit 429 oder 5xx, ist das vorübergehend (serviceUnavailable), außer
 * er ist dabei gesund (GET /server/health): Dann lag es an der Datei (500 bei einer Ausnahme während der Prüfung,
 * CheckHandler.java), und sie stünde sonst in jedem Lauf vorn und hielte alle späteren auf (wie bei Gotenberg,
 * server/ansicht/ansicht.ts). 400 und 422 (das XML lässt sich nicht verarbeiten) sind ein Befund der Datei.
 */
export async function validateRemotely(
  xml: string,
  url: string,
  { fetchRequest = fetch, timeoutMs = 120_000 }: { fetchRequest?: FetchRequest; timeoutMs?: number } = {},
): Promise<EInvoiceCheck> {
  const isHealthy = () =>
    fetchRequest(new URL("/server/health", url).href, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).then(
      async (r) => {
        await r.body?.cancel().catch(() => {});
        return r.status === 200;
      },
      () => false,
    );
  let res: Response;
  try {
    res = await fetchRequest(url, {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: xml,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError" && (await isHealthy()))
      throw validationError("Der Validator konnte die Datei nicht prüfen (Zeitlimit)");
    throw unavailable("Validator nicht erreichbar");
  }
  if (res.status === 429) throw unavailable("Validator ausgelastet (429)");
  if (res.status >= 500) {
    await res.body?.cancel().catch(() => {});
    if (await isHealthy()) throw validationError(`Der Validator konnte die Datei nicht prüfen (${res.status})`);
    throw unavailable(`Validator antwortet ${res.status}`);
  }
  const text = await readReportWithLimit(res);
  if (res.status === 400 || res.status === 422) {
    return {
      gueltig: false,
      szenario: null,
      fehler: 1,
      warnungen: 0,
      meldungen: [{ stufe: "fehler", code: null, text: "Das XML lässt sich nicht verarbeiten" }],
    };
  }
  const check = parseReport(text);
  if (!check || (res.status !== 200 && res.status !== 406))
    throw unavailable(`Unerwartete Antwort des Validators (${res.status})`);
  return check;
}

/**
 * Prüft E-Rechnungen, die gelesen und noch nicht geprüft sind (nicht gelöscht). Ist der Dienst nicht da, endet der Lauf
 * ohne Eintrag und versucht es beim nächsten wieder; Dokumente, die vor dem Einschalten kamen, prüft er nachträglich.
 */
export async function validateInvoices(
  { db, speicher: storage }: DocumentEnvironment,
  url: string,
  { batchSize = 10, fetchRequest }: { batchSize?: number; fetchRequest?: FetchRequest } = {},
): Promise<{ geprueft: number; ungueltig: number; meldung?: string }> {
  const pending = await db.execute<{ id: string; sha256: string; mime_type: string }>(sql`
    select d.id, d.sha256, d.mime_type from dokumente d join inhalte i on i.dokument_id = d.id
     where i.erechnung is not null
       and not exists (select 1 from erechnung_pruefungen p where p.dokument_id = d.id)
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am limit ${batchSize}`);
  let checked = 0;
  let invalid = 0;
  for (const d of pending) {
    let check: EInvoiceCheck;
    try {
      const bytes = await storage.laden(d.sha256).catch(() => {
        throw unavailable("Speicher nicht erreichbar");
      });
      const xml = await readInvoiceXmlInWorker(new Uint8Array(bytes), d.mime_type).catch(() => null);
      check = xml
        ? await validateRemotely(xml, url, { fetchRequest })
        : {
            gueltig: false,
            szenario: null,
            fehler: 1,
            warnungen: 0,
            meldungen: [{ stufe: "fehler", code: null, text: "Das XML der E-Rechnung lässt sich nicht lesen" }],
          };
    } catch (err) {
      if (isUnavailable(err)) return { geprueft: checked, ungueltig: invalid, meldung: (err as Error).message };
      // Sonst ein Befund der Datei (validationError): festhalten, damit sie spätere nicht aufhält
      const text = normalizeMessage(err instanceof Error ? err.message : "Nicht prüfbar");
      check = {
        gueltig: false,
        szenario: null,
        fehler: 1,
        warnungen: 0,
        meldungen: [{ stufe: "fehler", code: null, text }],
      };
    }
    await db
      .insert(invoiceChecks)
      .values({ dokumentId: d.id, ...check })
      .onConflictDoNothing();
    checked++;
    if (!check.gueltig) invalid++;
  }
  return { geprueft: checked, ungueltig: invalid };
}

/** Die Prüfung einer E-Rechnung, null ohne (keine E-Rechnung, noch nicht geprüft oder ohne Validator) */
export async function invoiceCheck(db: DocumentEnvironment["db"], documentId: string) {
  const [p] = await db
    .select({
      gueltig: invoiceChecks.gueltig,
      szenario: invoiceChecks.szenario,
      fehler: invoiceChecks.fehler,
      warnungen: invoiceChecks.warnungen,
      meldungen: invoiceChecks.meldungen,
      geprueftAm: invoiceChecks.geprueftAm,
    })
    .from(invoiceChecks)
    .where(eq(invoiceChecks.dokumentId, documentId));
  return p ? { ...p, meldungen: p.meldungen as EInvoiceMessage[], geprueftAm: p.geprueftAm.toISOString() } : null;
}
