import type { Datenbank } from "../db/client.ts";
import type { quellen } from "../db/schema.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { type GmailOptions, GmailThrottledError, isRefusal, openGmail } from "./gmail.ts";
import { drainQueue, enqueue, markFetched, SLICE_MS } from "./mail-queue.ts";

export const GMAIL_READ_ONLY =
  "Bei Google Workspace darf Belegt nur lesen: Eine Aktion bräuchte Schreibrechte auf jedes Postfach der Firma. Die Mails bleiben dort, wie sie sind.";

/** So oft liest Belegt die ganze Liste, falls der Verlauf etwas nicht meldet, etwa eine Mail aus dem Spam */
const FULL_LIST_MS = 24 * 3_600_000;

type SourceRow = Pick<
  typeof quellen.$inferSelect,
  "id" | "benutzer" | "ordner" | "alleOrdner" | "jmapStand" | "vollabgleichAm"
>;

export interface GmailSteps {
  aufnehmen: (roh: Uint8Array, id: string) => Promise<void>;
  speichern: (stand: { jmapStand: string; vollabgleichAm?: Date }) => Promise<unknown>;
}

/** Holt neue Mails einer Quelle aus Google Workspace über die Warteschlange (mail-queue.ts) */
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
  return drainQueue(db, q.id, ende, {
    load: ({ id, pruefen }) => gmail.load(id, pruefen),
    aufnehmen,
    fetched: (id) => markFetched(db, q.id, id),
    isRefusal,
    isFatal: (err) => err instanceof CompanyAccessError || err instanceof GmailThrottledError,
    server: "Google",
  });
}
