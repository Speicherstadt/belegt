import { fileURLToPath } from "node:url";
import { extractEmbeddedXml } from "@speicherstadt/einvoice/read-pdf";
import type { PdfReader } from "@speicherstadt/pdf";
import { eq, like, sql } from "drizzle-orm";
import { inhalte, vorschaubilder } from "../db/schema.ts";
import { detectMimeType } from "../documents/mime-type.ts";
import { OFFICE_MIME_TYPES, officeText } from "../documents/office.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { looksLikeMail } from "../mail/bcc.ts";
import { withoutBcc } from "../mail/mail-head.ts";
import { eingedeutscht, pdfText, voruebergehend } from "../pdf/leser.ts";
import { type ERechnung, eRechnungLesen, speicherbar } from "./erechnung.ts";
import { ausfuehren, bildText, MAX_SEITEN, ocrVerfuegbar, pdfScanText } from "./ocr.ts";

const OFFICE: string[] = Object.values(OFFICE_MIME_TYPES);
/** Was der Worker immer liest (ohne Texterkennung); unbekannte Dateien prüft er auf Office oder Text */
export const LESBAR = ["application/pdf", "application/xml", "text/plain", "application/octet-stream", ...OFFICE];

/** So viel Text wird höchstens gespeichert; für die Suche reicht das, das Original bleibt vollständig */
const MAX_TEXT = 1_000_000;

/** Namen eingebetteter E-Rechnungen: ZUGFeRD 1 und 2, Factur-X und XRechnung im PDF */
const EINGEBETTET = /^(factur-x|zugferd-invoice|xrechnung)\.xml$/i;

export interface Gelesen {
  text: string;
  erechnung: ERechnung | null;
  /** Text aus der Texterkennung */
  ocr?: boolean;
}

/** Bilder, die Tesseract liest; HEIC nicht */
const BILDER = ["image/jpeg", "image/png", "image/webp"];

/** Ein PDF mit so wenig Text ist ein Scan */
const OHNE_TEXT = (text: string) => text.replace(/\s/g, "").length < 20;

/** Gekürzt auf MAX_TEXT, ohne Zeichen, die Postgres nicht speichert (speicherbar) */
const fuerDatenbank = (text: string) => speicherbar(text.slice(0, MAX_TEXT));

export async function eingebettetesXml(bytes: Uint8Array): Promise<string | null> {
  const eingebettet = await extractEmbeddedXml(bytes);
  return eingebettet && EINGEBETTET.test(eingebettet.filename) ? eingebettet.xml : null;
}

/**
 * Text eines PDFs über den Leser für PDFs (server/pdf/leser.ts), bei einem Scan mit ocr über die Texterkennung. Das
 * PDF selbst öffnet dieser Prozess dabei nie.
 */
async function pdfTextLesen(
  bytes: Uint8Array,
  erechnung: ERechnung | null,
  { ocr, frist, leser }: { ocr: boolean; frist?: number; leser?: PdfReader },
): Promise<Gelesen> {
  const text = await pdfText(bytes, { maxZeichen: MAX_TEXT, frist, leser });
  if (ocr && OHNE_TEXT(text))
    return { text: fuerDatenbank(await pdfScanText(bytes, { frist, leser })), erechnung, ocr: true };
  return { text: fuerDatenbank(text), erechnung };
}

/** Der Typ, nach dem gelesen wird: Ältere Dokumente stehen als unbekannte Datei da, ihr Typ kommt dann aus dem Inhalt */
const typVon = (bytes: Uint8Array, gespeichert: string) =>
  gespeichert === "application/octet-stream" ? detectMimeType(bytes) : gespeichert;

/**
 * Liest Text und E-Rechnung aus einer Datei. Mit ocr gehen Bilder und PDFs ohne Text durch die Texterkennung, sonst
 * ergeben sie leeren Text.
 */
export async function lesen(bytes: Uint8Array, gespeichert: string, { ocr = false } = {}): Promise<Gelesen> {
  const mimeType = typVon(bytes, gespeichert);
  if (mimeType === "application/pdf") {
    const xml = await eingebettetesXml(bytes);
    return pdfTextLesen(bytes, xml ? eRechnungLesen(xml) : null, { ocr });
  }
  if (OFFICE.includes(mimeType)) return { text: fuerDatenbank(officeText(bytes, mimeType)), erechnung: null };
  if (mimeType === "text/plain")
    return { text: withoutBcc(fuerDatenbank(new TextDecoder().decode(bytes))), erechnung: null };
  if (ocr && BILDER.includes(mimeType))
    return { text: fuerDatenbank(await bildText(bytes)), erechnung: null, ocr: true };
  if (mimeType === "application/xml") {
    const xml = new TextDecoder().decode(bytes);
    return { text: "", erechnung: eRechnungLesen(xml) };
  }
  return { text: "", erechnung: null };
}

/**
 * Das XML einer E-Rechnung: die Datei selbst (XRechnung) oder das in ein PDF eingebettete (ZUGFeRD, Factur-X); null,
 * wenn es keine E-Rechnung ist. Für die Prüfung mit dem KoSIT-Validator (server/erechnung/)
 */
export async function eRechnungXml(bytes: Uint8Array, gespeichert: string): Promise<string | null> {
  const mimeType = typVon(bytes, gespeichert);
  if (mimeType === "application/xml") {
    const xml = new TextDecoder().decode(bytes);
    return eRechnungLesen(xml) ? xml : null;
  }
  if (mimeType !== "application/pdf") return null;
  const xml = await eingebettetesXml(bytes);
  return xml && eRechnungLesen(xml) ? xml : null;
}

const KIND = fileURLToPath(new URL("./lesen-kind.ts", import.meta.url));

/**
 * lesen mit Zeitlimit, ohne dass dieser Prozess eine fremde Datei selbst auseinandernimmt: Den Text eines PDFs holt
 * der Leser für PDFs in seinem Arbeitsprozess, alles andere (die eingebettete E-Rechnung, Office, Bilder) liest ein
 * eigener Bun-Prozess, der nach dem Zeitlimit beendet wird. Ein bösartiges oder kaputtes PDF hielte sonst den ganzen
 * Worker an, mit Mailabruf und Webhooks.
 */
export async function lesenImKind(
  bytes: Uint8Array,
  gespeichert: string,
  { ocr = false, zeitlimit = 10 * 60_000, leser }: { ocr?: boolean; zeitlimit?: number; leser?: PdfReader } = {},
): Promise<Gelesen> {
  const mimeType = typVon(bytes, gespeichert);
  if (mimeType !== "application/pdf") {
    // Als Gruppe: Mit ocr startet das Kind Tesseract, das mit ihm enden muss
    const aus = await ausfuehren("bun", [KIND, mimeType, ocr ? "ocr" : ""], bytes, zeitlimit, { gruppe: true });
    const gelesen = JSON.parse(aus) as Gelesen | { fehler: string };
    if ("fehler" in gelesen) throw new Error(gelesen.fehler);
    return gelesen;
  }
  const frist = Date.now() + zeitlimit;
  const aus = await ausfuehren("bun", [KIND, mimeType, "erechnung"], bytes, zeitlimit);
  const { erechnung } = JSON.parse(aus) as { erechnung: ERechnung | null };
  return pdfTextLesen(bytes, erechnung, { ocr, frist, leser }).catch((err) => {
    throw eingedeutscht(err);
  });
}

/** eRechnungXml im eigenen Prozess mit Zeitlimit, aus demselben Grund wie lesenImKind */
export async function eRechnungXmlImKind(bytes: Uint8Array, mimeType: string, zeitlimit = 60_000) {
  const aus = await ausfuehren("bun", [KIND, mimeType, "xml"], bytes, zeitlimit);
  return (JSON.parse(aus) as { xml: string | null }).xml;
}

/** Ob ein Dokument der Text einer Mail ist, die als Datei im Archiv liegt; PDFs und Office-Dateien nie */
const isMailFile = (d: { mime_type: string; dateiname: string | null }) =>
  ["text/plain", "application/octet-stream"].includes(d.mime_type) && looksLikeMail(d.mime_type, d.dateiname);

/**
 * Das Original, oder null, wenn der Speicher gerade nicht antwortet (S3 oder Netzlaufwerk weg). Fehlt die Datei oder ist
 * sie beschädigt, wirft es: Das liegt am Dokument und hält die übrigen nicht auf.
 */
async function loadOriginal(speicher: Umgebung["speicher"], sha256: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await speicher.laden(sha256));
  } catch (err) {
    if ((await speicher.pruefen(sha256).catch(() => "ok")) === "ok") return null;
    throw err;
  }
}

/**
 * Liest die Inhalte der Dokumente, die noch keine haben (PDF und XML, mit Texterkennung auch Bilder; nicht gelöscht).
 * Kommt die Texterkennung später dazu, liest es Scans und Bilder ohne Text noch einmal. Läuft im Worker, damit der
 * Upload schnell bleibt und jeder Weg ins Archiv erfasst ist. Ein Fehler wird festgehalten, damit dieselbe Datei
 * nicht in jedem Lauf wieder scheitert; antwortet der Speicher nicht, endet der Lauf ohne Eintrag. leser ist der Leser für PDFs; Tests geben einen mit engen Grenzen.
 */
export async function inhalteErzeugen(
  { db, speicher }: Umgebung,
  {
    stapel = 20,
    ocr = ocrVerfuegbar(),
    zeitlimit,
    leser,
  }: { stapel?: number; ocr?: boolean; zeitlimit?: number; leser?: PdfReader } = {},
) {
  const lesbar = sql`array[${sql.join(
    LESBAR.map((b) => sql`${b}`),
    sql`, `,
  )}]::text[]`;
  const bilder = sql`array[${sql.join(
    BILDER.map((b) => sql`${b}`),
    sql`, `,
  )}]::text[]`;
  const offen = await db.execute<{ id: string; sha256: string; mime_type: string; dateiname: string | null }>(sql`
    select d.id, d.sha256, d.mime_type, d.dateiname from dokumente d
      left join inhalte i on i.dokument_id = d.id
     where (d.mime_type = any(${lesbar}) or (${ocr} and d.mime_type = any(${bilder})))
       and (i.dokument_id is null
            or (${ocr} and not i.ocr and i.fehler is null
                and (d.mime_type = 'application/pdf' or d.mime_type = any(${bilder}))
                and length(regexp_replace(i.text, '[[:space:]]', '', 'g')) < 20))
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am limit ${stapel}`);
  let gelesen = 0;
  let fehler = 0;
  for (const d of offen) {
    try {
      const bytes = await loadOriginal(speicher, d.sha256);
      if (!bytes) return { gelesen, fehler, meldung: "Speicher nicht erreichbar" };
      const g = await lesenImKind(bytes, d.mime_type, { ocr, zeitlimit, leser });
      const text = isMailFile(d) ? withoutBcc(g.text, true) : g.text;
      const werte = { text, erechnung: g.erechnung, ocr: g.ocr ?? false, fehler: null, erzeugtAm: new Date() };
      await db
        .insert(inhalte)
        .values({ dokumentId: d.id, ...werte })
        .onConflictDoUpdate({ target: inhalte.dokumentId, set: werte });
      gelesen++;
    } catch (err) {
      // Nicht die Schuld der Datei (Herunterfahren, zu viele Aufträge): beim nächsten Lauf noch einmal
      if (voruebergehend(err)) continue;
      // Die Meldung eines Datenbankfehlers enthält die Parameter, also den Text; sie gehört nicht in die Zeile
      const meldung = speicherbar(
        (err instanceof Error && !(err.cause || "code" in err) ? err.message : "Nicht lesbar")
          .split("\n")[0]!
          .slice(0, 500),
      );
      await db
        .insert(inhalte)
        .values({ dokumentId: d.id, fehler: meldung })
        .onConflictDoUpdate({ target: inhalte.dokumentId, set: { fehler: meldung } });
      fehler++;
    }
  }
  return { gelesen, fehler };
}

/**
 * Nimmt Blindkopien aus Texten, die Belegt vor withoutBcc gelesen hat. Läuft beim Start des Workers; der Text ist
 * abgeleitet, das Original bleibt. Gibt zurück, wie viele Texte sich geändert haben
 */
export async function removeBccFromTexts(db: Umgebung["db"]): Promise<number> {
  const candidates = await db.execute<{ id: string; mime_type: string; dateiname: string | null }>(sql`
    select d.id, d.mime_type, d.dateiname from inhalte i join dokumente d on d.id = i.dokument_id
     where d.mime_type in ('text/plain', 'application/octet-stream') and i.text ~* '(^|\n|\r)(resent-)?bcc[ \t]*:'`);
  const changed: string[] = [];
  for (const d of candidates) {
    const [row] = await db.select({ text: inhalte.text }).from(inhalte).where(eq(inhalte.dokumentId, d.id));
    const text = row && withoutBcc(row.text, isMailFile(d));
    if (text === undefined || text === row!.text) continue;
    await db.update(inhalte).set({ text }).where(eq(inhalte.dokumentId, d.id));
    changed.push(d.id);
  }
  return changed.length;
}

/**
 * Gibt Dokumente wieder frei, an denen ein Ausfall von S3 als Fehler der Datei steht: So hielt Belegt ihn bis 0.1.4 fest.
 * Läuft beim Start des Workers; inhalteErzeugen schreibt solche Fehler nicht mehr. Gibt ihre Zahl zurück
 */
export const retryStorageErrors = async (db: Umgebung["db"]): Promise<number> =>
  (await db.delete(inhalte).where(like(inhalte.fehler, "S3 Lesen: %")).returning({ id: inhalte.dokumentId })).length;

export async function inhaltZu(db: Umgebung["db"], dokumentId: string) {
  const [i] = await db
    .select({
      erechnung: inhalte.erechnung,
      fehler: inhalte.fehler,
      ocr: inhalte.ocr,
      textLaenge: sql<number>`length(${inhalte.text})`,
      seiten: vorschaubilder.seiten,
    })
    .from(inhalte)
    // Die Seitenzahl zählt das Vorschaubild mit; ohne sie (Bild noch nicht erzeugt oder nicht möglich) fehlt der Hinweis
    .leftJoin(vorschaubilder, eq(vorschaubilder.dokumentId, inhalte.dokumentId))
    .where(eq(inhalte.dokumentId, dokumentId));
  if (!i) return null;
  const { seiten, ...rest } = i;
  return {
    ...rest,
    erechnung: i.erechnung as ERechnung | null,
    textLaenge: Number(i.textLaenge),
    ocrSeiten: i.ocr && !i.fehler && seiten && seiten > MAX_SEITEN ? { gelesen: MAX_SEITEN, gesamt: seiten } : null,
  };
}

/** Ein Ausschnitt des gelesenen Texts, für Programme, die nicht alles auf einmal brauchen */
export async function textZu(db: Umgebung["db"], dokumentId: string, von = 0, laenge = 20_000) {
  const [i] = await db
    .select({
      text: sql<string>`substr(${inhalte.text}, ${von + 1}, ${laenge})`,
      gesamt: sql<number>`length(${inhalte.text})`,
    })
    .from(inhalte)
    .where(eq(inhalte.dokumentId, dokumentId));
  return i ? { text: i.text, von, gesamt: Number(i.gesamt) } : null;
}
