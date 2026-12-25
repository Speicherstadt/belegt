import { and, desc, eq, not, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { gmailMessages, type quellen } from "../db/schema.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { type Candidate, type GmailOptions, GmailThrottledError, isRefusal, openGmail } from "./gmail.ts";

export const GMAIL_READ_ONLY =
  "Bei Google Workspace darf Belegt nur lesen: Eine Aktion bräuchte Schreibrechte auf jedes Postfach der Firma. Die Mails bleiben dort, wie sie sind.";

/** So oft liest Belegt die ganze Liste, falls der Verlauf etwas nicht meldet, etwa eine Mail aus dem Spam */
const FULL_LIST_MS = 24 * 3_600_000;
/** Gibt Google so viele nacheinander nicht her, liegt es nicht an einzelnen Mails */
const MAX_FAILURES_IN_A_ROW = 10;
/** So oft gilt ein Netz- oder Serverfehler bei derselben Mail als Störung; danach liegt es wohl an ihr */
const MAX_DISRUPTIONS = 10;
/**
 * Nach dieser Zeit kommen die übrigen Postfächer dran, und der nächste Abruf macht dort weiter: Der erste Abruf eines
 * großen Postfachs dauert sonst Tage, in denen anderswo gelöschte Mails verloren gingen
 */
const SLICE_MS = 5 * 60_000;
const CHUNK = 1000;
/** So viele wartende Kennungen lädt ein Abruf höchstens; mehr schafft er in seiner Zeit kaum */
const PAGE = 2000;

type SourceRow = Pick<
  typeof quellen.$inferSelect,
  "id" | "benutzer" | "ordner" | "alleOrdner" | "jmapStand" | "vollabgleichAm"
>;

export interface GmailSteps {
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>;
  speichern: (stand: { jmapStand: string; vollabgleichAm?: Date }) => Promise<unknown>;
}

const hier = (quelleId: string, id: string) => and(eq(gmailMessages.quelleId, quelleId), eq(gmailMessages.gmailId, id));

/** Reiht neue Kennungen ein; schon geholte und schon eingereihte bleiben, wie sie sind */
async function enqueue(db: Datenbank, quelleId: string, neue: Candidate[]) {
  for (const ab of Array.from({ length: Math.ceil(neue.length / CHUNK) }, (_, i) => i * CHUNK))
    await db
      .insert(gmailMessages)
      .values(neue.slice(ab, ab + CHUNK).map(({ id, pruefen }) => ({ quelleId, gmailId: id, pruefen })))
      .onConflictDoNothing();
}

/** Was noch zu holen ist: gescheiterte zuletzt, damit sie die übrigen nie aufhalten */
const pending = (db: Datenbank, quelleId: string) =>
  db
    .select({ id: gmailMessages.gmailId, pruefen: gmailMessages.pruefen, versuche: gmailMessages.versuche })
    .from(gmailMessages)
    .where(and(eq(gmailMessages.quelleId, quelleId), not(gmailMessages.geholt)))
    .orderBy(gmailMessages.versuche, desc(gmailMessages.gmailId))
    .limit(PAGE);

/**
 * Holt neue Mails einer Quelle aus Google Workspace. Erst kommen alle neuen Kennungen in die Warteschlange
 * (quellen_gmail_mails), dann rückt der Stand vor, dann holt Belegt sie einzeln: So überspringt weder ein Abbruch noch das
 * Ende eines Abschnitts etwas. Eine Mail, die Google nicht hergibt, bleibt eingereiht und steht für sich am Postfach
 * (missing-mails.ts), denn der Abruf selbst ist gelungen. unfertig: Es warten noch welche auf den nächsten Abruf
 */
export async function fetchGmailSource(
  db: Datenbank,
  q: SourceRow,
  geheimnis: string,
  { aufnehmen, speichern }: GmailSteps,
  { abschnittMs = SLICE_MS, ...optionen }: GmailOptions & { abschnittMs?: number },
): Promise<{ unfertig: boolean }> {
  const ende = Date.now() + abschnittMs;
  const label = q.alleOrdner ? null : q.ordner;
  const gmail = openGmail(geheimnis, q.benutzer, label, optionen);
  const jetzt = new Date();
  const faellig = !q.vollabgleichAm || jetzt.getTime() - q.vollabgleichAm.getTime() >= FULL_LIST_MS;
  const geaendert = q.jmapStand && !faellig ? await gmail.changed(q.jmapStand) : null;
  const { neue, stand } = geaendert ?? (await gmail.all());
  await enqueue(db, q.id, neue);
  await speichern({ jmapStand: stand, ...(geaendert ? {} : { vollabgleichAm: jetzt }) });

  const offen = await pending(db, q.id);
  const lauf = { neueInFolge: 0, inFolge: 0, angekommen: 0, nochNeue: false };
  /** Netz oder Server; am Postfach steht der Grund, solange sonst nichts ankommt */
  const stoerung: { fehler?: unknown } = {};
  for (const [i, { id, pruefen, versuche }] of offen.entries()) {
    // Mindestens eine je Abschnitt, sonst käme er nie voran
    if (i > 0 && Date.now() >= ende) {
      lauf.nochNeue = versuche === 0;
      break;
    }
    const mail = await gmail.load(id, pruefen).catch((fehler: unknown) => {
      if (fehler instanceof CompanyAccessError || fehler instanceof GmailThrottledError) throw fehler;
      return { fehler };
    });
    if (mail && "fehler" in mail) {
      await db
        .update(gmailMessages)
        .set({ versuche: sql`${gmailMessages.versuche} + 1` })
        .where(hier(q.id, id));
      if (!isRefusal(mail.fehler) && versuche < MAX_DISRUPTIONS) stoerung.fehler ??= mail.fehler;
      if (versuche === 0) lauf.neueInFolge++;
      if (++lauf.inFolge >= MAX_FAILURES_IN_A_ROW) break;
      continue;
    }
    lauf.neueInFolge = lauf.inFolge = 0;
    lauf.angekommen++;
    if (mail) {
      await aufnehmen(mail, id);
      await db.update(gmailMessages).set({ geholt: true }).where(hier(q.id, id));
    } else await db.delete(gmailMessages).where(hier(q.id, id));
  }
  // Schon länger fehlende stehen nur als Zahl am Postfach; neue in Folge heißen, dass gerade nichts geht
  const nichtsGeht = lauf.neueInFolge >= MAX_FAILURES_IN_A_ROW;
  if (stoerung.fehler && (nichtsGeht || !lauf.angekommen)) throw stoerung.fehler;
  if (nichtsGeht) throw new Error("Google gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder");
  // Eine volle Seite: Dahinter warten wohl noch ungeholte
  return { unfertig: lauf.nochNeue || (offen.length === PAGE && offen.at(-1)?.versuche === 0) };
}
