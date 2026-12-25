import { and, count, desc, eq, gt, not, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { gmailMessages, type quellen } from "../db/schema.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { type Candidate, type GmailOptions, GmailThrottledError, openGmail } from "./gmail.ts";

export const GMAIL_READ_ONLY =
  "Bei Google Workspace darf Belegt nur lesen: Eine Aktion bräuchte Schreibrechte auf jedes Postfach der Firma. Die Mails bleiben dort, wie sie sind.";

/** So oft liest Belegt die ganze Liste, falls der Verlauf etwas nicht meldet, etwa eine Mail aus dem Spam */
const FULL_LIST_MS = 24 * 3_600_000;
/** Gibt Google so viele nacheinander nicht her, liegt es nicht an einzelnen Mails */
const MAX_FAILURES_IN_A_ROW = 10;
const CHUNK = 1000;
/** So viele wartende Kennungen lädt ein Abruf höchstens; mehr schafft ein Abschnitt kaum (fetch-slice.ts) */
const PAGE = 2000;

type SourceRow = Pick<
  typeof quellen.$inferSelect,
  "id" | "benutzer" | "ordner" | "alleOrdner" | "jmapStand" | "vollabgleichAm"
>;

export interface GmailSteps {
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>;
  speichern: (stand: { jmapStand: string; vollabgleichAm?: Date }) => Promise<unknown>;
  /** Die Zeit dieses Abschnitts ist um (fetch-slice.ts) */
  zeitUm: () => boolean;
  /** Es warten noch welche auf den nächsten Abruf */
  unfertig: () => void;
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
 * (refusedMails), denn der Abruf selbst ist gelungen. Gibt zurück, wie viele das sind
 */
export async function fetchGmailSource(
  db: Datenbank,
  q: SourceRow,
  geheimnis: string,
  { aufnehmen, speichern, zeitUm, unfertig }: GmailSteps,
  optionen: GmailOptions,
): Promise<number> {
  const label = q.alleOrdner ? null : q.ordner;
  const gmail = openGmail(geheimnis, q.benutzer, label, optionen);
  const jetzt = new Date();
  const faellig = !q.vollabgleichAm || jetzt.getTime() - q.vollabgleichAm.getTime() >= FULL_LIST_MS;
  const geaendert = q.jmapStand && !faellig ? await gmail.changed(q.jmapStand) : null;
  const { neue, stand } = geaendert ?? (await gmail.all());
  await enqueue(db, q.id, neue);
  await speichern({ jmapStand: stand, ...(geaendert ? {} : { vollabgleichAm: jetzt }) });

  const offen = await pending(db, q.id);
  // Eine volle Seite: Dahinter warten wohl noch ungeholte
  if (offen.length === PAGE && offen.at(-1)?.versuche === 0) unfertig();
  const lauf = { fehlerInFolge: 0, geholt: 0 };
  for (const [i, { id, pruefen, versuche }] of offen.entries()) {
    // Mindestens eine je Abschnitt, sonst käme er nie voran
    if (i > 0 && zeitUm()) {
      if (versuche === 0) unfertig();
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
      if (++lauf.fehlerInFolge >= MAX_FAILURES_IN_A_ROW) break;
      continue;
    }
    lauf.fehlerInFolge = 0;
    lauf.geholt++;
    if (mail) {
      await aufnehmen(mail, id);
      await db.update(gmailMessages).set({ geholt: true }).where(hier(q.id, id));
    } else await db.delete(gmailMessages).where(hier(q.id, id));
  }
  // Nichts kam an: Das liegt nicht an einzelnen Mails, und das Postfach gilt nicht als abgerufen
  if (lauf.fehlerInFolge >= MAX_FAILURES_IN_A_ROW && !lauf.geholt)
    throw new Error("Google gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder");
  return (await refusedMails(db, q.id)).get(q.id) ?? 0;
}

/** Wie viele Mails Google je Quelle nicht herausgibt; Quellen ohne solche fehlen */
export async function refusedMails(db: Datenbank, quelleId?: string): Promise<Map<string, number>> {
  const zeilen = await db
    .select({ id: gmailMessages.quelleId, zahl: count() })
    .from(gmailMessages)
    .where(
      and(
        quelleId ? eq(gmailMessages.quelleId, quelleId) : undefined,
        not(gmailMessages.geholt),
        gt(gmailMessages.versuche, 0),
      ),
    )
    .groupBy(gmailMessages.quelleId);
  return new Map(zeilen.map((z) => [z.id, z.zahl]));
}
