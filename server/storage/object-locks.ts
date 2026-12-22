import { sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { objektsperren } from "../db/schema.ts";
import type { LockableStorage } from "./s3.ts";

/**
 * Hält die Sperren im Bucket mit den Fristen gleich: Jede Datei bleibt mindestens bis zum Ende des letzten Tags der
 * längsten Frist ihrer Dokumente gesperrt. Läuft im Worker, damit jeder Weg der Einordnung erfasst ist; ein Fehler
 * lässt den Eintrag offen, der nächste Lauf versucht es wieder.
 */

/** 0 Uhr in Berlin am Tag nach `date` (JJJJ-MM-TT), als Zeitpunkt; ab dann darf gelöscht werden */
export function dayAfterRetentionEnd(date: string): Date {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const utcMidnight = Date.UTC(year, month - 1, day + 1);
  for (const hours of [1, 2]) {
    const candidate = new Date(utcMidnight - hours * 3_600_000);
    const time = new Intl.DateTimeFormat("de-DE", {
      timeZone: "Europe/Berlin",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(candidate);
    if (time === "00:00") return candidate;
  }
  return new Date(utcMidnight);
}

export async function syncObjectLocks(db: Datenbank, storage: LockableStorage, { batchSize = 100 } = {}) {
  const pending = await db.execute<{ sha256: string; bis: string }>(sql`
    select d.sha256, max(e.frist_bis)::text as bis
      from dokumente d
      join lateral (select frist_bis from einordnungen x where x.dokument_id = d.id
                     order by x.erstellt_am desc, x.id desc limit 1) e on true
      left join objektsperren o on o.sha256 = d.sha256
     where e.frist_bis is not null
       -- Eine abgelaufene Frist braucht keine Sperre; S3 lehnt eine Sperre bis in die Vergangenheit ohnehin ab
       and e.frist_bis >= (now() at time zone 'Europe/Berlin')::date
       and not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     group by d.sha256, o.bis
    having o.bis is null or max(e.frist_bis) > o.bis
     limit ${batchSize}`);
  let updated = 0;
  let error: string | null = null;
  for (const row of pending) {
    try {
      await storage.lockUntil(row.sha256, dayAfterRetentionEnd(row.bis));
      await db
        .insert(objektsperren)
        .values({ sha256: row.sha256, bis: row.bis })
        .onConflictDoUpdate({ target: objektsperren.sha256, set: { bis: row.bis, gesetztAm: new Date() } });
      updated++;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
  return { updated, error };
}
