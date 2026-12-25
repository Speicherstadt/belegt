import { and, desc, eq, not, sql } from "drizzle-orm";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { gmailMessages } from "../db/schema.ts";

/*
 * Warteschlange für Postfächer, deren Mails eine feste Kennung haben (Gmail, JMAP; Tabelle quellen_gmail_mails): Erst
 * kommen alle neuen Kennungen hinein, dann rückt der Stand vor, dann holt Belegt sie einzeln. So überspringt weder ein
 * Abbruch noch das Ende eines Abschnitts etwas. Eine Mail, die der Server nicht hergibt, bleibt eingereiht und steht für
 * sich am Postfach (missing-mails.ts), denn der Abruf selbst ist gelungen.
 */

/** Gibt der Server so viele nacheinander nicht her, liegt es nicht an einzelnen Mails */
const MAX_FAILURES_IN_A_ROW = 10;
/** So oft gilt ein Netz- oder Serverfehler bei derselben Mail als Störung; danach liegt es wohl an ihr */
const MAX_DISRUPTIONS = 10;
/**
 * Nach dieser Zeit kommen die übrigen Postfächer dran, und der nächste Abruf macht dort weiter: Der erste Abruf eines
 * großen Postfachs dauert sonst Tage, in denen anderswo gelöschte Mails verloren gingen
 */
export const SLICE_MS = 5 * 60_000;
const CHUNK = 1000;
/** So viele wartende Kennungen lädt ein Abruf höchstens; mehr schafft er in seiner Zeit kaum */
const PAGE = 2000;

export interface Candidate {
  id: string;
  /** Nur Gmail: Labels noch unbekannt, vor dem Inhalt nachsehen, denn der kostet viel Kontingent */
  pruefen: boolean;
}

const at = (quelleId: string, id: string) => and(eq(gmailMessages.quelleId, quelleId), eq(gmailMessages.gmailId, id));

/** Reiht neue Kennungen ein; schon geholte und schon eingereihte bleiben, wie sie sind */
export async function enqueue(db: Datenbank | Tx, quelleId: string, neue: Candidate[]) {
  for (const ab of Array.from({ length: Math.ceil(neue.length / CHUNK) }, (_, i) => i * CHUNK))
    await db
      .insert(gmailMessages)
      .values(neue.slice(ab, ab + CHUNK).map(({ id, pruefen }) => ({ quelleId, gmailId: id, pruefen })))
      .onConflictDoNothing();
}

/** Die Quelle zeigt auf ein anderes Postfach: Dort bedeuten die Kennungen nichts oder etwas anderes */
export const dropQueue = (tx: Tx, quelleId: string) =>
  tx.delete(gmailMessages).where(eq(gmailMessages.quelleId, quelleId));

/** Merkt eine geholte Mail, damit eine neu gelesene Liste sie nicht noch einmal bringt */
export const markFetched = (db: Datenbank, quelleId: string, id: string) =>
  db.update(gmailMessages).set({ geholt: true }).where(at(quelleId, id));

export const removeFromQueue = (db: Datenbank, quelleId: string, id: string) =>
  db.delete(gmailMessages).where(at(quelleId, id));

/** Was noch zu holen ist: gescheiterte zuletzt, damit sie die übrigen nie aufhalten */
const pending = (db: Datenbank, quelleId: string) =>
  db
    .select({ id: gmailMessages.gmailId, pruefen: gmailMessages.pruefen, versuche: gmailMessages.versuche })
    .from(gmailMessages)
    .where(and(eq(gmailMessages.quelleId, quelleId), not(gmailMessages.geholt)))
    .orderBy(gmailMessages.versuche, desc(gmailMessages.gmailId))
    .limit(PAGE);

export interface QueueSteps {
  /** Rohdaten; null: Die Mail gibt es nicht mehr, oder sie gehört nicht dazu. waiting: sie und die nächsten */
  load: (mail: Candidate, waiting: () => string[]) => Promise<Uint8Array | null>;
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>;
  /** Nach der Aufnahme: vergessen oder als geholt merken */
  fetched: (id: string) => Promise<unknown>;
  /** Der Server lehnt diese eine Mail ab; sonst liegt es an Netz oder Server */
  isRefusal: (err: unknown) => boolean;
  /** Liegt nicht an der Mail und trifft jede weitere, etwa die Anmeldung: Der Abruf endet */
  isFatal: (err: unknown) => boolean;
  /** Wer nichts hergibt, für die Meldung */
  server: string;
}

/** Holt, was wartet, bis ende. unfertig: Es warten noch welche auf den nächsten Abruf */
export async function drainQueue(
  db: Datenbank,
  quelleId: string,
  ende: number,
  { load, aufnehmen, fetched, isRefusal, isFatal, server }: QueueSteps,
): Promise<{ unfertig: boolean }> {
  const offen = await pending(db, quelleId);
  const lauf = { neueInFolge: 0, inFolge: 0, angekommen: 0, nochNeue: false };
  /** Netz oder Server; am Postfach steht der Grund, solange sonst nichts ankommt */
  const stoerung: { fehler?: unknown } = {};
  for (const [i, { id, pruefen, versuche }] of offen.entries()) {
    // Mindestens eine je Abschnitt, sonst käme er nie voran
    if (i > 0 && Date.now() >= ende) {
      lauf.nochNeue = versuche === 0;
      break;
    }
    const waiting = () => offen.slice(i).map((m) => m.id);
    const mail = await load({ id, pruefen }, waiting).catch((fehler: unknown) => {
      if (isFatal(fehler)) throw fehler;
      return { fehler };
    });
    if (mail && "fehler" in mail) {
      await db
        .update(gmailMessages)
        .set({ versuche: sql`${gmailMessages.versuche} + 1` })
        .where(at(quelleId, id));
      if (!isRefusal(mail.fehler) && versuche < MAX_DISRUPTIONS) stoerung.fehler ??= mail.fehler;
      if (versuche === 0) lauf.neueInFolge++;
      if (++lauf.inFolge >= MAX_FAILURES_IN_A_ROW) break;
      continue;
    }
    lauf.neueInFolge = lauf.inFolge = 0;
    lauf.angekommen++;
    if (mail) {
      await aufnehmen(mail, id);
      await fetched(id);
    } else await removeFromQueue(db, quelleId, id);
  }
  // Schon länger fehlende stehen nur als Zahl am Postfach; neue in Folge heißen, dass gerade nichts geht
  const nichtsGeht = lauf.neueInFolge >= MAX_FAILURES_IN_A_ROW;
  if (stoerung.fehler && (nichtsGeht || !lauf.angekommen)) throw stoerung.fehler;
  if (nichtsGeht) throw new Error(`${server} gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder`);
  // Eine volle Seite: Dahinter warten wohl noch ungeholte
  return { unfertig: lauf.nochNeue || (offen.length === PAGE && offen.at(-1)?.versuche === 0) };
}
