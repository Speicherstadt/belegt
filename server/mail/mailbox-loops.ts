import type { DocumentEnvironment } from "../documents/documents.ts";
import { syncCompanyMailboxes } from "./company-mailboxes.ts";
import { openImapMailbox } from "./imapflow.ts";
import { OAUTH_PROVIDERS } from "./oauth.ts";
import { type MailboxPollingOptions, pollAllMailboxes } from "./polling.ts";

/* Schleifen des Workers (server/worker.ts) für Postfächer: abrufen und, davon unabhängig, die Liste der Firma abgleichen */

export interface MailboxLoopOptions extends MailboxPollingOptions {
  /** Abstand der Abrufe (ABRUF_MINUTEN) */
  minuten: number;
  /** Für Tests */
  schlafen?: (ms: number) => Promise<unknown>;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Ruft einmal ab; wahr, wenn ein Postfach noch nicht fertig ist */
async function pollMailboxesOnce(
  umgebung: DocumentEnvironment,
  schluessel: Buffer,
  optionen: MailboxPollingOptions,
): Promise<boolean> {
  const results = await pollAllMailboxes(umgebung, schluessel, openImapMailbox, optionen);
  for (const [name, e] of Object.entries(results)) {
    if (e.laeuft) {
      console.log(`Abruf ${name}: läuft schon in einem anderen Prozess oder wurde unterbrochen, später noch einmal`);
      continue;
    }
    const existingAttachments = e.anhaengeVorhanden ? `, ${e.anhaengeVorhanden} Anhänge schon im Archiv` : "";
    console.log(
      `Abruf ${name}: ${e.neu} neu, ${e.doppelt} doppelt${existingAttachments}${e.unfertig ? ", noch nicht fertig" : ""}${e.refused ? `, ${e.refused} nicht angekommen` : ""}${e.fehler ? `, Fehler: ${e.fehler}` : ""}`,
    );
    const a = e.aktionen;
    if (a.ausgefuehrt || a.entfallen || a.fehler)
      console.log(
        `Aktionen im Postfach ${name}: ${a.ausgefuehrt} ausgeführt, ${a.entfallen} entfallen, ${a.fehler} Fehler`,
      );
  }
  return Object.values(results).some((e) => e.unfertig);
}

/**
 * Zwei Schleifen nebeneinander: Ein erster Abruf kann Tage dauern, der Abgleich darf nicht auf ihn warten. Fällig ist er
 * einmal am Tag (syncCompanyMailboxes), nach einem Fehler stündlich wieder. Ein Abruf, der gerade läuft, endet mit der
 * nächsten Mail, wenn der Abgleich sein Postfach als verschwunden meldet (polling.ts).
 */
export function mailboxLoops(
  umgebung: DocumentEnvironment,
  schluessel: Buffer,
  { minuten, schlafen = Bun.sleep, ...optionen }: MailboxLoopOptions,
): Promise<never>[] {
  const abrufen = async (): Promise<never> => {
    for (;;) {
      const unfertig = await pollMailboxesOnce(umgebung, schluessel, optionen).catch((err) => {
        console.error(`Abruf fehlgeschlagen: ${errorMessage(err)}`);
        return false;
      });
      // Ein großes Postfach bei Google oder JMAP macht gleich weiter (mail-queue.ts); dazwischen kamen alle übrigen dran
      await schlafen(unfertig ? 1000 : minuten * 60_000);
    }
  };
  const abgleichen = async (): Promise<never> => {
    for (;;) {
      for (const anbieter of OAUTH_PROVIDERS)
        await syncCompanyMailboxes(umgebung.db, schluessel, anbieter, "system:firmenpostfaecher", {
          nurFaellig: true,
        }).then(
          (r) => r && console.log(`Abgleich der Firmenpostfächer (${anbieter}): ${r.fehler ?? "fertig"}`),
          (err) => console.error(`Abgleich der Firmenpostfächer (${anbieter}) fehlgeschlagen: ${errorMessage(err)}`),
        );
      await schlafen(3_600_000);
    }
  };
  return [abrufen(), abgleichen()];
}
