import type { Umgebung } from "../dokumente/dokumente.ts";
import { retryStorageErrors } from "./original.ts";

/** Dokumente, deren Datei sich nicht lesen ließ, stündlich noch einmal; das erste Mal beim Start des Workers */
export async function storageRetryLoop(db: Umgebung["db"]) {
  for (;;) {
    await retryStorageErrors(db).then(
      (count) => count && console.log(`Speicher: ${count} Fehler freigegeben, die Dokumente kommen noch einmal dran`),
      (err) => console.error(`Speicher: Fehler nicht freigegeben: ${err instanceof Error ? err.message : err}`),
    );
    await Bun.sleep(3_600_000);
  }
}
