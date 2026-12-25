import type { Umgebung } from "../dokumente/dokumente.ts";
import { type AbrufOptionen, alleAbrufen } from "./abruf.ts";
import { syncCompanyMailboxes } from "./company-mailboxes.ts";
import { imapOeffnen } from "./imapflow.ts";
import { ANBIETER } from "./oauth.ts";

/* Schleifen des Workers (server/worker.ts) für Postfächer: abrufen und, davon unabhängig, die Liste der Firma abgleichen */

export interface MailboxLoopOptions extends AbrufOptionen {
  /** Abstand der Abrufe (ABRUF_MINUTEN) */
  minuten: number;
  /** Für Tests */
  schlafen?: (ms: number) => Promise<unknown>;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function pollMailboxesOnce(umgebung: Umgebung, schluessel: Buffer, optionen: AbrufOptionen) {
  const results = await alleAbrufen(umgebung, schluessel, imapOeffnen, optionen);
  for (const [name, e] of Object.entries(results)) {
    const existingAttachments = e.anhaengeVorhanden ? `, ${e.anhaengeVorhanden} Anhänge schon im Archiv` : "";
    console.log(
      `Abruf ${name}: ${e.neu} neu, ${e.doppelt} doppelt${existingAttachments}${e.fehler ? `, Fehler: ${e.fehler}` : ""}`,
    );
    const a = e.aktionen;
    if (a.ausgefuehrt || a.entfallen || a.fehler)
      console.log(
        `Aktionen im Postfach ${name}: ${a.ausgefuehrt} ausgeführt, ${a.entfallen} entfallen, ${a.fehler} Fehler`,
      );
  }
}

/**
 * Zwei Schleifen nebeneinander: Ein erster Abruf kann Tage dauern, der Abgleich darf nicht auf ihn warten. Fällig ist er
 * einmal am Tag (syncCompanyMailboxes), nach einem Fehler stündlich wieder. Ein Abruf, der gerade läuft, endet mit der
 * nächsten Mail, wenn der Abgleich sein Postfach als verschwunden meldet (abruf.ts).
 */
export function mailboxLoops(
  umgebung: Umgebung,
  schluessel: Buffer,
  { minuten, schlafen = Bun.sleep, ...optionen }: MailboxLoopOptions,
): Promise<never>[] {
  const abrufen = async (): Promise<never> => {
    for (;;) {
      await pollMailboxesOnce(umgebung, schluessel, optionen).catch((err) =>
        console.error(`Abruf fehlgeschlagen: ${errorMessage(err)}`),
      );
      await schlafen(minuten * 60_000);
    }
  };
  const abgleichen = async (): Promise<never> => {
    for (;;) {
      for (const anbieter of ANBIETER)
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
