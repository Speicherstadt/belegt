import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import type { Mail } from "./eml.ts";

/**
 * So viele Anhänge einer Mail werden höchstens eigene Dokumente. Jedes braucht wegen Siegel, Audit-Log und Suche mehrere
 * Millisekunden unter der Hash-Kette, auf die alle anderen Aufnahmen warten; gemessen: 6 Sekunden bei 1.000
 */
export const MAX_ATTACHMENTS = 1000;

/** Welche dieser Originale schon als Dokument im Archiv liegen */
async function archivedHashes(db: Datenbank, hashes: string[]): Promise<Set<string>> {
  // Ein Parameter für alle: Postgres nimmt je Abfrage höchstens 65 535
  const rows = await db.execute<{ sha256: string }>(sql`
    select distinct d.sha256 from dokumente d
     where d.sha256 in (select json_array_elements_text(${JSON.stringify(hashes)}::json))
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`);
  return new Set([...rows].map((r) => r.sha256));
}

/**
 * Hat die Mail mehr Anhänge als MAX_ATTACHMENTS, bleiben die übrigen nur im Original; das steht dann über ihrem Text,
 * und so sehen es alle, die sie öffnen. Dateien kommen vor Bildern aus dem Text dran. Was schon im Archiv liegt, bleibt
 * verknüpft: Wer es nicht sehen darf, sieht auch die Mail nicht (server/zugang/sicht.ts)
 */
export async function limitAttachments(db: Datenbank, mail: Mail): Promise<{ mail: Mail; notice: string }> {
  if (mail.anhaenge.length <= MAX_ATTACHMENTS) return { mail, notice: "" };
  const sorted = [...mail.anhaenge.filter((a) => !a.eingebettet), ...mail.anhaenge.filter((a) => a.eingebettet)];
  const rest = sorted.slice(MAX_ATTACHMENTS);
  const archived = await archivedHashes(
    db,
    rest.map((a) => a.sha256),
  );
  // Je Original genügt eine Verknüpfung; dieselbe Datei kann hundertfach an der Mail hängen
  const linked = new Map(rest.filter((a) => archived.has(a.sha256)).map((a) => [a.sha256, a]));
  const kept = sorted.slice(0, MAX_ATTACHMENTS);
  for (const { sha256 } of kept) linked.delete(sha256);
  kept.push(...linked.values());
  const missing = mail.anhaenge.length - kept.length;
  if (!missing) return { mail: { ...mail, anhaenge: kept }, notice: "" };
  const notice = `[Hinweis von Belegt: Diese Mail hat ${mail.anhaenge.length} Anhänge. ${missing} davon sind keine eigenen Dokumente und stehen nur im Original der Mail.]`;
  const ungelesen = [mail.ungelesen, `${missing} Anhänge über der Grenze von ${MAX_ATTACHMENTS}`]
    .filter(Boolean)
    .join(", ");
  return { mail: { ...mail, anhaenge: kept, text: `${notice}\n\n${mail.text}`, ungelesen }, notice };
}
