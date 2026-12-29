import { rm } from "node:fs/promises";
import { join } from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { ImportError, ImportRun, PaperlessSource } from "../../shared/api/paperless.ts";
import { RETENTION_KINDS } from "../../shared/retention.ts";
import { encrypt } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { importMappingsTable, importRunsTable, paperlessSourcesTable } from "../db/schema.ts";
import { normalizePaperlessUrl } from "./api.ts";

/*
 * Quellen, Läufe und Zuordnungen des Imports aus Paperless-ngx. Das API-Token geht nur hinein und liegt verschlüsselt
 * in ciphertext (server/crypto.ts); keine Antwort und kein Eintrag im Audit-Log enthält es. Ein Export liegt bis zum
 * Ende seines Laufs als <id>.zip im Importordner, den Server und Worker teilen.
 */

export const PaperlessSourceInput = z.object({
  name: z.string().trim().min(1).max(200),
  url: z
    .string()
    .trim()
    .max(2000)
    .transform((u, ctx) => {
      const a = normalizePaperlessUrl(u);
      if (!a) {
        ctx.addIssue({ code: "custom", message: "Adresse mit http:// oder https://" });
        return z.NEVER;
      }
      return a;
    }),
  token: z.string().trim().min(1).max(500),
});

export const ImportMappingInput = z.object({
  art: z.enum(["dokumenttyp", "tag"]),
  name: z.string().trim().min(1).max(200),
  zielArt: z.enum(RETENTION_KINDS).exclude(["freiwillig"]),
});

export type PublicPaperlessSource = PaperlessSource;

const withoutCredentials = ({
  ciphertext: _,
  ...q
}: typeof paperlessSourcesTable.$inferSelect): PublicPaperlessSource => q;

export async function createPaperlessSource(
  db: Database,
  key: Buffer,
  e: z.infer<typeof PaperlessSourceInput>,
  actor: string,
): Promise<PublicPaperlessSource> {
  const [created] = await withActor(db, actor, (tx) =>
    tx
      .insert(paperlessSourcesTable)
      .values({ name: e.name, url: e.url, ciphertext: encrypt(key, Buffer.from(e.token)) })
      .returning(),
  );
  return withoutCredentials(created!);
}

export async function listPaperlessSources(db: Database): Promise<PublicPaperlessSource[]> {
  return (await db.select().from(paperlessSourcesTable).orderBy(asc(paperlessSourcesTable.erstelltAm))).map(
    withoutCredentials,
  );
}

const RUNNABLE_STATUSES = ["wartet", "laeuft"] as const;

/** Ein Fehler, den die Oberfläche zeigen kann (409); keine Klasse, nur ein Error mit Kennung */
export const importBusyError = (message: string) => Object.assign(new Error(message), { belegt: true as const });
export const isImportBusyError = (err: unknown): err is Error & { belegt: true } =>
  err instanceof Error && "belegt" in err;

/** Startet einen Lauf über die API; läuft für die Quelle schon einer, ein Konflikt */
export async function createApiImportRun(db: Database, sourceId: string, actor: string) {
  return withActor(db, actor, async (tx) => {
    // Sperre je Quelle, damit zwei Klicks nicht zwei Läufe anlegen
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`belegt_import:${sourceId}`}, 0))`);
    const [q] = await tx
      .select({ id: paperlessSourcesTable.id })
      .from(paperlessSourcesTable)
      .where(eq(paperlessSourcesTable.id, sourceId));
    if (!q) return null;
    const [activeRun] = await tx
      .select({ id: importRunsTable.id })
      .from(importRunsTable)
      .where(and(eq(importRunsTable.quelleId, sourceId), inArray(importRunsTable.status, [...RUNNABLE_STATUSES])));
    if (activeRun) throw importBusyError("Für diese Quelle läuft schon ein Import");
    const [run] = await tx
      .insert(importRunsTable)
      .values({ art: "api", quelleId: sourceId, gestartetVon: actor })
      .returning();
    return run!;
  });
}

/**
 * Legt den Lauf für einen hochgeladenen Export an. store legt die Datei ab, bevor der Lauf sichtbar wird
 * (in derselben Transaktion): Der Worker findet nie einen Lauf ohne seine Datei.
 */
export async function createExportImportRun(
  db: Database,
  filename: string | null,
  actor: string,
  store: (importId: string) => Promise<void>,
) {
  return withActor(db, actor, async (tx) => {
    const [run] = await tx
      .insert(importRunsTable)
      .values({ art: "export", dateiname: filename?.slice(0, 300) || null, gestartetVon: actor })
      .returning();
    await store(run!.id);
    return run!;
  });
}

export const importArchivePath = (folder: string, importId: string) => join(folder, `${importId}.zip`);

/** Entfernt den Export eines Laufs aus dem Importordner; fehlt er schon, auch gut */
export const removeImportArchive = (folder: string | undefined, importId: string) =>
  folder ? rm(importArchivePath(folder, importId), { force: true }) : Promise.resolve();

export type PaperlessImportRun = ImportRun;

/** Die Läufe, neueste zuerst, mit ihren Zahlen */
export async function listImportRuns(
  db: Database,
  { limit = 50 }: { limit?: number } = {},
): Promise<PaperlessImportRun[]> {
  const rows = await db.execute<{
    id: string;
    art: PaperlessImportRun["art"];
    quelle_id: string | null;
    quelle: string | null;
    dateiname: string | null;
    status: PaperlessImportRun["status"];
    gesamt: number | null;
    neu: string;
    doppelt: string;
    fehler: string;
    vorher: string;
    meldung: string | null;
    hinweise: string[];
    abbrechen_von: string | null;
    gestartet_von: string;
    erstellt_am: Date;
    begonnen_am: Date | null;
    beendet_am: Date | null;
  }>(sql`
    select i.*, q.name as quelle,
           (select count(*) from import_eintraege e where e.import_id = i.id and e.ergebnis = 'uebernommen') as neu,
           (select count(*) from import_eintraege e where e.import_id = i.id and e.ergebnis = 'doppelt') as doppelt,
           (select count(*) from import_eintraege e where e.import_id = i.id and e.ergebnis = 'fehler') as fehler,
           (select count(distinct e.paperless_id) from import_eintraege e join importe v on v.id = e.import_id
             where i.quelle_id is not null and v.quelle_id = i.quelle_id and v.erstellt_am < i.erstellt_am
               and e.ergebnis in ('uebernommen', 'doppelt')
               and not exists (select 1 from import_eintraege x where x.import_id = i.id and x.paperless_id = e.paperless_id)) as vorher
      from importe i left join paperless_quellen q on q.id = i.quelle_id
     order by i.erstellt_am desc, i.id desc
     limit ${limit}`);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return [...rows].map((z) => ({
    id: z.id,
    art: z.art,
    quelleId: z.quelle_id,
    quelle: z.quelle,
    dateiname: z.dateiname,
    status: z.status,
    gesamt: z.gesamt,
    uebernommen: Number(z.neu) + Number(z.doppelt) + Number(z.vorher),
    doppelt: Number(z.doppelt),
    fehler: Number(z.fehler),
    meldung: z.meldung,
    hinweise: z.hinweise,
    abbrechen: z.abbrechen_von !== null,
    gestartetVon: z.gestartet_von,
    erstelltAm: new Date(z.erstellt_am).toISOString(),
    begonnenAm: iso(z.begonnen_am),
    beendetAm: iso(z.beendet_am),
  }));
}

/** Fehler eines Laufs mit Grund, in der Reihenfolge der Paperless-IDs */
export async function listImportErrors(db: Database, importId: string): Promise<ImportError[]> {
  const rows = await db.execute<{ paperless_id: number; titel: string | null; grund: string }>(sql`
    select paperless_id, titel, grund from import_eintraege
     where import_id = ${importId} and ergebnis = 'fehler' order by paperless_id limit 1000`);
  return [...rows].map((z) => ({ paperlessId: Number(z.paperless_id), titel: z.titel, grund: z.grund }));
}

/**
 * Bricht einen Lauf ab: wartet er noch, sofort (und der Export wird entfernt); läuft er, hört der Worker nach dem
 * laufenden Dokument auf. false, wenn es keinen offenen Lauf mit dieser ID gibt.
 */
export async function cancelImportRun(db: Database, importId: string, actor: string, importDirectory?: string) {
  const cancelled = await withActor(db, actor, (tx) =>
    tx
      .update(importRunsTable)
      .set({ status: "abgebrochen", abbrechenVon: actor, beendetAm: sql`now()` })
      .where(and(eq(importRunsTable.id, importId), eq(importRunsTable.status, "wartet")))
      .returning({ id: importRunsTable.id, art: importRunsTable.art }),
  );
  if (cancelled[0]) {
    if (cancelled[0].art === "export") await removeImportArchive(importDirectory, importId);
    return true;
  }
  const requested = await withActor(db, actor, (tx) =>
    tx
      .update(importRunsTable)
      .set({ abbrechenVon: actor })
      .where(
        and(
          eq(importRunsTable.id, importId),
          eq(importRunsTable.status, "laeuft"),
          sql`${importRunsTable.abbrechenVon} is null`,
        ),
      )
      .returning({ id: importRunsTable.id }),
  );
  return requested.length > 0;
}

export async function listImportMappings(db: Database) {
  return db
    .select()
    .from(importMappingsTable)
    .orderBy(asc(importMappingsTable.art), asc(sql`lower(${importMappingsTable.name})`));
}

export async function createImportMapping(db: Database, e: z.infer<typeof ImportMappingInput>, actor: string) {
  try {
    const [created] = await withActor(db, actor, (tx) => tx.insert(importMappingsTable).values(e).returning());
    return created!;
  } catch (err) {
    const c = err as { code?: string; cause?: { code?: string } };
    if ((c.code ?? c.cause?.code) === "23505") throw importBusyError("Für diesen Namen gibt es schon eine Zuordnung");
    throw err;
  }
}

export async function deleteImportMapping(db: Database, id: string, actor: string): Promise<boolean> {
  const removed = await withActor(db, actor, (tx) =>
    tx.delete(importMappingsTable).where(eq(importMappingsTable.id, id)).returning({ id: importMappingsTable.id }),
  );
  return removed.length > 0;
}

/** Für die Verfahrensdokumentation: abgeschlossene und laufende Läufe mit Zahlen, älteste zuerst */
export async function listImportsForProcedureDocumentation(db: Database) {
  return (await listImportRuns(db, { limit: 500 })).filter((l) => l.status !== "wartet").reverse();
}
