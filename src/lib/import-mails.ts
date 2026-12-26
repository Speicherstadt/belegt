import { api } from "./api.ts";
import type { MailImportErgebnis } from "./api-dokumente.ts";
import { type FailedUpload, reasonOf } from "./upload-files.ts";

export interface MailImport {
  results: MailImportErgebnis[];
  failed: FailedUpload[];
}

/** Importiert Mail-Dateien nacheinander. Scheitert eine, kommen die übrigen trotzdem dran */
export async function importMails(files: File[]): Promise<MailImport> {
  const done: MailImport = { results: [], failed: [] };
  for (const file of files) {
    try {
      done.results.push(await api.mailsImportieren(file));
    } catch (err) {
      done.failed.push({ name: file.name, reason: reasonOf(err) });
    }
  }
  return done;
}
