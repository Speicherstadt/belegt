import { api, type Doppelt } from "./api.ts";
import { ApiFehler } from "./api-aufruf.ts";

/** Eine Datei, die nicht angekommen ist, mit der Meldung des Servers oder des Browsers */
export interface FailedUpload {
  name: string;
  reason: string;
}

export interface UploadResult {
  added: number;
  duplicates: Doppelt[];
  failed: FailedUpload[];
}

export const NOTHING_UPLOADED: UploadResult = { added: 0, duplicates: [], failed: [] };

export const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Der Server nimmt diese Datei auch beim nächsten Versuch nicht an, anders als bei einem Fehler im Netz */
export const isRejected = (err: unknown) => err instanceof ApiFehler && [400, 403, 413].includes(err.status);

/**
 * Lädt Dateien nacheinander hoch. Scheitert eine, kommen die übrigen trotzdem dran; am Ende steht fest, welche fehlen.
 * Was schon im Archiv liegt, legt der Server nicht noch einmal an (duplicates). Das Ergebnis zählt ab before weiter.
 */
export async function uploadFiles(
  files: File[],
  onStep: (result: UploadResult) => void = () => {},
  before: UploadResult = NOTHING_UPLOADED,
): Promise<UploadResult> {
  const result = { added: before.added, duplicates: [...before.duplicates], failed: [...before.failed] };
  for (const file of files) {
    try {
      const { doppelt } = await api.hochladen(file);
      if (doppelt) result.duplicates.push(doppelt);
      else result.added += 1;
    } catch (err) {
      result.failed.push({ name: file.name, reason: reasonOf(err) });
    }
    onStep({ ...result });
  }
  return result;
}
