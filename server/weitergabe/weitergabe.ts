import { and, eq, sql } from "drizzle-orm";
import type { Forwarding } from "../../shared/api/workflows.ts";
import { recordAccesses } from "../access-log/access-log.ts";
import { decrypt } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import { forwardingsTable, workflowSecretsTable, workflows } from "../db/schema.ts";
import type { DocumentEnvironment } from "../documents/documents.ts";
import { originalWithheld, WITHHELD } from "../mail/original-access.ts";
import type { Aktion } from "../workflows/workflows.ts";

/*
 * Workflow-Aktion „Original an Adresse senden“ (docs/workflows.md#original-an-adresse-senden): Der Workflow merkt die
 * Weitergabe vor (server/workflows/ausfuehren.ts), der Worker sendet das Original als multipart/form-data mit
 * Wiederholung. Erfolg ist eine Antwort 2xx; einer Weiterleitung folgt er nicht (wie die Webhooks,
 * server/webhooks/webhooks.ts: nur http und https, redirect manual, Zeitlimit), damit eine Antwort des Empfängers das
 * Original nicht an eine andere Adresse lenkt. Je Dokument und Aktion höchstens ein erfolgreicher Versand: eine Zeile in
 * weitergaben, die Postgres nach dem Erfolg festhält. Der Wert der Kopfzeile steht nie in Log, Audit-Log oder Fehler.
 */

type Senden = Extract<Aktion, { art: "senden" }>;
export type Abfragen = (url: string, init: RequestInit) => Promise<Response>;

export const AKTEUR = "system:weitergabe";

/** Minuten bis zum nächsten Versuch nach dem n-ten Fehlschlag; danach gibt Belegt auf (zusammen etwa zwei Tage) */
export const WARTEN_MINUTEN = [1, 5, 15, 60, 180, 360, 720, 1440];

/**
 * Ob ein erneuter Versuch etwas ändern kann: ohne Antwort, bei Zeitüberschreitung, „zu früh“, zu vielen Anfragen und
 * Fehlern des Empfängers ja; eine Weiterleitung oder eine Ablehnung der Anfrage (4xx) bleibt, wie sie ist
 */
export const voruebergehend = (status: number | null) =>
  status === null || status === 408 || status === 425 || status === 429 || status >= 500;

/** Was ein Platzhalter einsetzen kann */
export interface Angaben {
  id: string;
  asn: number;
  dateiname: string | null;
  titel: string | null;
  /** Tag der Entstehung aus der Einordnung, sonst der des Eingangs (JJJJ-MM-TT) */
  datum: string;
  eingang: string;
  art: string | null;
  korrespondent: string | null;
  dokumenttyp: string | null;
  url: string;
}

/** {titel}, {asn}, {datum} … durch die Angaben des Dokuments ersetzen; Unbekanntes bleibt stehen */
export function platzhalterErsetzen(text: string, a: Angaben): string {
  const werte: Record<string, string> = {
    id: a.id,
    asn: String(a.asn),
    dateiname: a.dateiname ?? "",
    titel: a.titel ?? a.dateiname ?? "",
    datum: a.datum,
    eingang: a.eingang,
    art: a.art ?? "",
    korrespondent: a.korrespondent ?? "",
    dokumenttyp: a.dokumenttyp ?? "",
    url: a.url,
  };
  return text.replace(/\{([a-z]+)\}/g, (ganz, name: string) => werte[name] ?? ganz);
}

async function angaben(db: DocumentEnvironment["db"], dokumentId: string, basisUrl: string) {
  const [z] = await db.execute<{
    id: string;
    sha256: string;
    asn: string;
    dateiname: string | null;
    titel: string | null;
    entstanden: string | null;
    eingang: string;
    art: string | null;
    korrespondent: string | null;
    dokumenttyp: string | null;
    geloescht: boolean;
    mime_type: string;
  }>(sql`
    select d.id, d.sha256, d.mime_type, a.nummer as asn, d.dateiname, e.titel, e.entstanden::text as entstanden, e.art,
           (d.eingegangen_am at time zone 'Europe/Berlin')::date::text as eingang,
           (select k.name from dokument_korrespondenten dk join korrespondenten k on k.id = dk.korrespondent_id
             where dk.dokument_id = d.id) as korrespondent,
           (select ty.name from dokument_dokumenttypen dd join dokumenttypen ty on ty.id = dd.dokumenttyp_id
             where dd.dokument_id = d.id) as dokumenttyp,
           exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht
      from dokumente d join archivnummern a on a.dokument_id = d.id
      left join lateral (select * from einordnungen x where x.dokument_id = d.id
                          order by x.erstellt_am desc, x.id desc limit 1) e on true
     where d.id = ${dokumentId}`);
  if (!z) return null;
  return {
    sha256: z.sha256,
    geloescht: z.geloescht,
    mimeType: z.mime_type,
    angaben: {
      id: z.id,
      asn: Number(z.asn),
      dateiname: z.dateiname,
      titel: z.titel,
      datum: z.entstanden ?? z.eingang,
      eingang: z.eingang,
      art: z.art,
      korrespondent: z.korrespondent,
      dokumenttyp: z.dokumenttyp,
      url: new URL(`/dokumente/${z.id}`, basisUrl).href,
    } satisfies Angaben,
  };
}

/** Die Anfrage: das Original im Dateifeld, die festen Felder mit eingesetzten Platzhaltern, die Kopfzeile */
export function anfrageBauen(
  aktion: Senden,
  bytes: Uint8Array,
  a: Angaben,
  kopfwert: string | null,
): { url: string; init: RequestInit } {
  const form = new FormData();
  for (const f of aktion.felder) form.append(f.name, platzhalterErsetzen(f.wert, a));
  form.append(aktion.dateifeld, new File([new Uint8Array(bytes)], a.dateiname ?? `ASN-${a.asn}`));
  const headers: Record<string, string> = {};
  if (aktion.kopfzeile && kopfwert) headers[aktion.kopfzeile.name] = kopfwert;
  return { url: aktion.url, init: { method: "POST", body: form, headers, redirect: "manual" } };
}

/** Meldung eines Fehlers ohne Anfrage oder Kopfzeilen, gekürzt */
const meldung = (err: unknown) =>
  (err instanceof Error ? `${err.name === "TimeoutError" ? "Zeitüberschreitung: " : ""}${err.message}` : "Fehler")
    .split("\n")[0]!
    .slice(0, 300);

/**
 * Die nächste fällige Weitergabe holen und vormerken, damit ein zweiter Worker sie nicht zugleich sendet. Immer nur eine:
 * Die Vormerkung muss länger halten als das Senden selbst (Zeitlimit und Laden der Datei, dafür fünf Minuten mehr); für
 * einen ganzen Stapel liefe sie ab, während die letzte noch auf ihre Antwort wartet.
 */
async function naechste(db: DocumentEnvironment["db"], zeitlimit: number) {
  return withActor(db, AKTEUR, async (tx) => {
    const [z] = await tx.execute<{
      id: string;
      workflow_id: string;
      position: number;
      dokument_id: string;
      versuche: number;
    }>(sql`
      select id, workflow_id, position, dokument_id, versuche from weitergaben
       where stand = 'offen' and naechster_versuch <= now()
       order by naechster_versuch, id limit 1 for update skip locked`);
    if (!z) return null;
    const sekunden = Math.ceil(zeitlimit / 1000) + 300;
    await tx
      .update(forwardingsTable)
      .set({ naechsterVersuch: sql`now() + make_interval(secs => ${sekunden})` })
      .where(eq(forwardingsTable.id, z.id));
    return z;
  });
}

async function festhalten(
  db: DocumentEnvironment["db"],
  id: string,
  werte: Partial<typeof forwardingsTable.$inferInsert>,
) {
  await withActor(db, AKTEUR, (tx) => tx.update(forwardingsTable).set(werte).where(eq(forwardingsTable.id, id)));
}

/** Der Wert der Kopfzeile einer Aktion, entschlüsselt; null ohne */
async function kopfwertZu(db: DocumentEnvironment["db"], schluessel: Buffer, workflowId: string, position: number) {
  const [g] = await db
    .select({ ciphertext: workflowSecretsTable.ciphertext })
    .from(workflowSecretsTable)
    .where(and(eq(workflowSecretsTable.workflowId, workflowId), eq(workflowSecretsTable.position, position)));
  return g ? decrypt(schluessel, g.ciphertext).toString() : null;
}

/**
 * Ein Lauf über die fälligen Weitergaben: senden, Ergebnis festhalten, bei einem vorübergehenden Fehler später wieder
 * (WARTEN_MINUTEN), sonst aufgeben. Gelöschte Dokumente, gelöschte Workflows und Journalberichte
 * entfallen.
 */
export async function weitergeben(
  { db, speicher }: DocumentEnvironment,
  {
    schluessel,
    basisUrl,
    abfragen = fetch,
    stapel = 10,
    zeitlimit = 60_000,
  }: { schluessel: Buffer; basisUrl: string; abfragen?: Abfragen; stapel?: number; zeitlimit?: number },
): Promise<{ gesendet: number; fehler: number }> {
  let gesendet = 0;
  let fehler = 0;
  for (let i = 0; i < stapel; i++) {
    const z = await naechste(db, zeitlimit);
    if (!z) break;
    const [w] = await db.select().from(workflows).where(eq(workflows.id, z.workflow_id));
    const aktion = (w?.aktionen as Aktion[] | undefined)?.[z.position];
    const dok = await angaben(db, z.dokument_id, basisUrl);
    if (!w || aktion?.art !== "senden" || !dok || dok.geloescht) {
      await festhalten(db, z.id, {
        stand: "entfallen",
        fehler: !dok || dok.geloescht ? "Dokument gelöscht" : "Workflow gelöscht",
      });
      continue;
    }
    const versuche = z.versuche + 1;
    let status: number | null = null;
    let text: string | null = null;
    try {
      const load = async () => new Uint8Array(await speicher.laden(dok.sha256));
      // Blindkopien bekommt ein Programm nie (docs/mitarbeiter-mails.md)
      const withheld = await originalWithheld(db, { ...dok.angaben, mimeType: dok.mimeType }, null, load);
      if (withheld) {
        await festhalten(db, z.id, { stand: "entfallen", fehler: WITHHELD[withheld] });
        continue;
      }
      const bytes = await load();
      const kopfwert = await kopfwertZu(db, schluessel, w.id, z.position);
      const { url, init } = anfrageBauen(aktion, bytes, dok.angaben, kopfwert);
      await recordAccesses(db, { weitergabeId: z.id }, "workflow", [z.dokument_id]);
      const res = await abfragen(url, { ...init, signal: AbortSignal.timeout(zeitlimit) });
      status = res.status;
      await res.body?.cancel().catch(() => {});
      if (res.ok) {
        await festhalten(db, z.id, {
          stand: "gesendet",
          versuche,
          letzterVersuch: new Date(),
          httpStatus: status,
          fehler: null,
          gesendetAm: new Date(),
        });
        gesendet++;
        continue;
      }
      text = status >= 300 && status < 400 ? `Weiterleitung (${status}), nicht gefolgt` : `Antwort ${status}`;
    } catch (err) {
      text = meldung(err);
    }
    fehler++;
    const nochmal = voruebergehend(status) && versuche <= WARTEN_MINUTEN.length;
    await festhalten(db, z.id, {
      stand: nochmal ? "offen" : "fehlgeschlagen",
      versuche,
      letzterVersuch: new Date(),
      httpStatus: status,
      fehler: text,
      ...(nochmal ? { naechsterVersuch: new Date(Date.now() + WARTEN_MINUTEN[versuche - 1]! * 60_000) } : {}),
    });
  }
  return { gesendet, fehler };
}

export type Weitergabe = Forwarding;

/** Die Weitergaben eines Dokuments, älteste zuerst */
export async function weitergabenZu(db: DocumentEnvironment["db"], dokumentId: string): Promise<Weitergabe[]> {
  const zeilen = await db
    .select({ w: forwardingsTable, aktionen: workflows.aktionen })
    .from(forwardingsTable)
    .leftJoin(workflows, eq(workflows.id, forwardingsTable.workflowId))
    .where(eq(forwardingsTable.dokumentId, dokumentId))
    .orderBy(forwardingsTable.erstelltAm, forwardingsTable.id);
  return zeilen.map(({ w, aktionen }) => {
    const a = (aktionen as Aktion[] | null)?.[w.position];
    return {
      id: w.id,
      workflowName: w.workflowName,
      ziel: a?.art === "senden" ? new URL(a.url).host : null,
      stand: w.stand as Weitergabe["stand"],
      versuche: w.versuche,
      letzterVersuch: w.letzterVersuch?.toISOString() ?? null,
      naechsterVersuch: w.stand === "offen" ? w.naechsterVersuch.toISOString() : null,
      httpStatus: w.httpStatus,
      fehler: w.fehler,
      gesendetAm: w.gesendetAm?.toISOString() ?? null,
    };
  });
}
