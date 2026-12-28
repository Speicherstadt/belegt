import { canSeeEnvelopes } from "../../shared/roles.ts";
import type { AuthenticatedUser } from "../auth.ts";
import type { Database } from "../db/client.ts";
import { hidesBcc, looksLikeMail } from "./bcc.ts";
import { journalReportOf } from "./deliveries.ts";

/*
 * Die eine Stelle, die entscheidet, wer das Original einer Mail bekommt (docs/mitarbeiter-mails.md). Nennt es Blindkopien, sehen
 * es nur Zugänge, die auch Umschläge sehen (canSeeEnvelopes), und ein Mitarbeiter, der die Mail selbst geschickt hat.
 */

/** Wer das Original bekommen soll; null: Dritte (Link zum Teilen, „Öffnen mit …“, Workflow) */
export type Reader = Pick<AuthenticatedUser, "role" | "token" | "sichtbereich"> | null;

/** Warum es das Original nicht gibt: ein Journalbericht, oder Blindkopien im Original oder ein unklarer Kopf */
export type Withheld = "journalbericht" | "bcc";

export const WITHHELD: Record<Withheld, string> = {
  journalbericht: "Das Original ist ein Journalbericht und nennt auch Blindkopien (BCC)",
  bcc: "Im Original stehen Blindkopien (BCC), oder es lässt sich nicht sicher lesen",
};

const ownAddresses = (reader: Reader) =>
  reader && !reader.token ? (reader.sichtbereich?.mailadressen ?? []).map((a) => a.toLowerCase()) : [];

/** Für eine Mail, die nicht selbst als Dokument im Archiv liegt, etwa die aus einem Journalbericht */
export const mailWithheld = async (reader: Reader, raw: Uint8Array): Promise<boolean> =>
  !canSeeEnvelopes(reader) && (await hidesBcc(raw, ownAddresses(reader), true));

/** Dateien, die Belegt an ihrem Inhalt erkennt; eine Mail ist nicht darunter, also liest sie hier auch niemand */
const NEVER_MAIL = /^(application\/pdf|image\/)/;

/** Warum reader das Original nicht bekommt; null: Er bekommt es. load holt es nur, wenn das nötig ist */
export async function originalWithheld(
  db: Database,
  document: { id: string; mimeType: string; dateiname: string | null },
  reader: Reader,
  load: () => Promise<Uint8Array | null>,
): Promise<Withheld | null> {
  if (canSeeEnvelopes(reader)) return null;
  if (await journalReportOf(db, document.id)) return "journalbericht";
  if (NEVER_MAIL.test(document.mimeType)) return null;
  const isMail = looksLikeMail(document.mimeType, document.dateiname);
  // null: Die Datei fehlt oder wurde verändert, dann weiß niemand, was darin stand
  const raw = await load();
  return !raw || (await hidesBcc(raw, ownAddresses(reader), isMail)) ? "bcc" : null;
}
