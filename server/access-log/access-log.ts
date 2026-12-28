import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type AccessKind, MAX_DAYS, SUGGESTED_DAYS } from "../../shared/access-log.ts";
import type { AccessLogSettings, AccessPage } from "../../shared/api/access-log.ts";
import type { AuthenticatedUser } from "../auth.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { accessLogSettings } from "../db/schema.ts";

/*
 * Zugriffsprotokoll (docs/zugriffsprotokoll.md#zugriffsprotokoll). Welche Route wie zählt, steht in routes.ts; eingetragen wird
 * nur hier, bevor etwas hinausgeht: Scheitert der Eintrag, gibt Belegt nichts heraus. Ein Protokoll mit unbemerkten
 * Lücken wäre schlechter als eine Störung, die jemand meldet.
 */

export const NOT_LOGGED =
  "Der Zugriff ließ sich nicht protokollieren, und ohne Eintrag gibt Belegt nichts heraus. Bitte gleich noch einmal versuchen.";
/** Für Aufrufe, die schon geschrieben haben, bevor der Eintrag scheiterte */
export const CHANGE_SAVED =
  "Die Änderung ist gespeichert. Belegt konnte den Zugriff aber nicht protokollieren und gibt deshalb den neuen Stand nicht heraus. Bitte gleich noch einmal laden.";

/**
 * So lange gelten Anfragen derselben Person zum selben Dokument als ein Öffnen: Eine Seite lädt Angaben, Mail, Text und
 * Verlauf einzeln und beim Zurückkehren in den Tab noch einmal. Downloads fasst Belegt nie zusammen.
 */
export const OPENING_MINUTES = 10;
const MERGED: ReadonlySet<AccessKind> = new Set(["geoeffnet", "mcp"]);

/** Kennung der Sperre in Postgres (zwei Zahlen, ein eigener Raum neben den Sperren mit einer) */
const LOCK_CLASS = 16_500;

/** Wer zugreift: eine Person, ein Programm mit API-Token oder ein Workflow über seine Weitergabe */
export type Accessor = { userId: string } | { tokenId: string } | { weitergabeId: string };

export const accessorOf = (n: Pick<AuthenticatedUser, "id" | "token">): Accessor =>
  n.token ? { tokenId: n.id } : { userId: n.id };

const columnsOf = (who: Accessor) => ({
  userId: "userId" in who ? who.userId : null,
  tokenId: "tokenId" in who ? who.tokenId : null,
  weitergabeId: "weitergabeId" in who ? who.weitergabeId : null,
});

export const AccessLogInput = z.object({ an: z.boolean(), tage: z.number().int().min(1).max(MAX_DAYS) });

export async function loadAccessLogSettings(db: Database): Promise<AccessLogSettings> {
  const [s] = await db
    .select({ an: accessLogSettings.an, tage: accessLogSettings.tage })
    .from(accessLogSettings)
    .where(eq(accessLogSettings.id, 1));
  return s ?? { an: false, tage: SUGGESTED_DAYS };
}

/**
 * Schaltet ein oder aus und setzt die Frist; steht mit Person im Audit-Log. Löscht gleich, was die neue Frist nicht mehr
 * zulässt; gelingt das nicht, holt es der Worker nach, und die Einstellung gilt trotzdem.
 */
export async function saveAccessLogSettings(
  db: Database,
  input: z.infer<typeof AccessLogInput>,
  actor: string,
): Promise<AccessLogSettings> {
  await withActor(db, actor, (tx) =>
    tx
      .insert(accessLogSettings)
      .values({ id: 1, ...input })
      .onConflictDoUpdate({ target: accessLogSettings.id, set: { ...input, geaendertAm: sql`now()` } }),
  );
  await deleteExpiredAccesses(db).catch((err) =>
    console.error("Zugriffsprotokoll: Löschen fehlgeschlagen:", err instanceof Error ? (err.cause ?? err) : err),
  );
  return input;
}

/** So viele Dokumente trägt eine Anweisung höchstens ein; ein Export kann alle Mails des Archivs enthalten */
const BLOCK = 1000;

type Execute = Pick<Database, "execute">;

/** Trägt die Dokumente ein, wenn das Protokoll in diesem Moment noch an ist */
const insertAccesses = (db: Execute, who: Accessor, kind: AccessKind, ids: string[]) => {
  const { userId, tokenId, weitergabeId } = columnsOf(who);
  return db.execute(sql`
    insert into zugriffe (art, dokument_id, user_id, token_id, weitergabe_id)
    select ${kind}, d.id::uuid, ${userId}, ${tokenId}::uuid, ${weitergabeId}::uuid
      from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) d(id)
     where exists (select 1 from zugriffsprotokoll_einstellungen where id = 1 and an)
    on conflict (weitergabe_id) do nothing`);
};

/** Trägt alle ein oder keins, in Blöcken */
const insertAll = (db: Database, who: Accessor, kind: AccessKind, ids: string[]) =>
  db.transaction(async (tx) => {
    const starts = Array.from({ length: Math.ceil(ids.length / BLOCK) }, (_, i) => i * BLOCK);
    for (const start of starts) await insertAccesses(tx, who, kind, ids.slice(start, start + BLOCK));
  });

/** Ob dieselbe Person das Dokument gerade schon geöffnet hat */
async function recentlyOpened(db: Execute, who: Accessor, kind: AccessKind, id: string): Promise<boolean> {
  const { userId, tokenId } = columnsOf(who);
  const rows = await db.execute(sql`
    select 1 from zugriffe
     where dokument_id = ${id}::uuid and art = ${kind} and zeit > now() - make_interval(mins => ${OPENING_MINUTES})
       and user_id is not distinct from ${userId} and token_id is not distinct from ${tokenId}::uuid
     limit 1`);
  return rows.length > 0;
}

/** Ein Öffnen: Von gleichzeitigen Anfragen trägt nur eine ein, die anderen warten kurz auf sie */
async function recordOpening(db: Database, who: Accessor, kind: AccessKind, documentId: string): Promise<void> {
  // Eine UUID gilt auch groß geschrieben; die Sperre braucht für dasselbe Dokument denselben Schlüssel
  const id = documentId.toLowerCase();
  if (await recentlyOpened(db, who, kind, id)) return;
  await db.transaction(async (tx) => {
    const key = [kind, id, ...Object.values(who)].join(":");
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_CLASS}, hashtext(${key}))`);
    if (!(await recentlyOpened(tx, who, kind, id))) await insertAccesses(tx, who, kind, [id]);
  });
}

/**
 * Trägt Zugriffe ein, je Dokument einen, wenn das Protokoll an ist. Wirft mit NOT_LOGGED, wenn das nicht gelingt; wer
 * aufruft, gibt dann nichts heraus.
 */
export async function recordAccesses(db: Database, who: Accessor, kind: AccessKind, ids: string[]): Promise<void> {
  try {
    if (!ids.length || !(await loadAccessLogSettings(db)).an) return;
    if (!MERGED.has(kind)) await insertAll(db, who, kind, ids);
    else for (const id of ids) await recordOpening(db, who, kind, id);
  } catch (err) {
    console.error("Zugriffsprotokoll: Eintrag gescheitert:", err instanceof Error ? (err.cause ?? err) : err);
    throw new Error(NOT_LOGGED);
  }
}

/** Löscht, was älter ist als die Frist, auch wenn das Protokoll inzwischen aus ist; der Worker ruft das stündlich auf */
export async function deleteExpiredAccesses(db: Database): Promise<number> {
  const r = await db.execute(sql`
    delete from zugriffe where zeit < now() - (
      select make_interval(days => tage) from zugriffsprotokoll_einstellungen where id = 1)`);
  return r.count;
}

export const PAGE_SIZE = 50;

/** Ein Tag, den auch Postgres kennt: Das Jahr 0 gibt es dort nicht */
const Day = z.iso.date().refine((d) => d >= "0001-01-01");

export const AccessFilter = z.object({
  dokument: z.uuid().optional(),
  /** ID einer Person, eines API-Tokens oder eines Workflows */
  wer: z
    .string()
    .max(200)
    .refine((s) => !s.includes("\0"))
    .optional(),
  von: Day.optional(),
  bis: Day.optional(),
  seite: z.coerce.number().int().min(1).max(1_000_000).default(1),
});

type AccessRow = {
  id: string;
  zeit: Date;
  art: AccessKind;
  wer_art: "person" | "token" | "workflow";
  wer_id: string;
  wer_name: string;
  entzogen: boolean;
  ohne_antwort: boolean;
  dokument_id: string;
  asn: string;
  name: string | null;
  geloescht: boolean;
  gesamt: number;
};

/** Zugriffe innerhalb der Frist mit dem heutigen Namen dessen, der zugegriffen hat; gespeichert ist nur der Verweis */
const RETAINED = sql`
  select z.id, z.zeit, z.art, z.dokument_id,
         case when z.user_id is not null then 'person' when z.token_id is not null then 'token' else 'workflow' end as wer_art,
         coalesce(z.user_id, z.token_id::text, w.workflow_id::text) as wer_id,
         coalesce(u.email, k.name, w.workflow_name) as wer_name,
         (u.entzogen_am is not null or k.widerrufen_am is not null) as entzogen,
         coalesce(w.stand <> 'gesendet' and w.http_status is null, false) as ohne_antwort
    from zugriffe z
    join zugriffsprotokoll_einstellungen e on e.id = 1 and z.zeit >= now() - make_interval(days => e.tage)
    left join "user" u on u.id = z.user_id
    left join api_tokens k on k.id = z.token_id
    left join weitergaben w on w.id = z.weitergabe_id`;

/** Eine Seite der Zugriffe, neueste zuerst, und alle, die in der Frist zugegriffen haben (für den Filter) */
export async function listAccesses(db: Database, filter: z.infer<typeof AccessFilter>): Promise<AccessPage> {
  const { dokument, wer, von, bis, seite } = filter;
  const conditions = [
    dokument && sql`r.dokument_id = ${dokument}::uuid`,
    wer && sql`r.wer_id = ${wer}`,
    von && sql`r.zeit >= (${von}::date)::timestamp at time zone 'Europe/Berlin'`,
    bis && sql`r.zeit < (${bis}::date + 1)::timestamp at time zone 'Europe/Berlin'`,
  ].filter((c) => typeof c === "object");
  const where = and(...conditions) ?? sql`true`;
  const [rows, [count], people] = await Promise.all([
    db.execute<AccessRow>(sql`
      select r.*, a.nummer as asn, coalesce(e.titel, d.dateiname) as name,
             exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht
        from (select * from (${RETAINED}) r where ${where}
               order by r.zeit desc, r.id desc limit ${PAGE_SIZE} offset ${(seite - 1) * PAGE_SIZE}) r
        join dokumente d on d.id = r.dokument_id
        join archivnummern a on a.dokument_id = d.id
        left join lateral (select titel from einordnungen x where x.dokument_id = d.id
                            order by x.erstellt_am desc, x.id desc limit 1) e on true
       order by r.zeit desc, r.id desc`),
    db.execute<{ n: number }>(sql`select count(*)::int as n from (${RETAINED}) r where ${where}`),
    db.execute<Pick<AccessRow, "wer_art" | "wer_id" | "wer_name">>(sql`
      select distinct wer_art, wer_id, wer_name from (${RETAINED}) r order by wer_name, wer_id`),
  ]);
  return {
    eintraege: rows.map((r) => ({
      id: Number(r.id),
      zeit: new Date(r.zeit).toISOString(),
      art: r.art,
      wer: { art: r.wer_art, id: r.wer_id, name: r.wer_name, entzogen: r.entzogen },
      ohneAntwort: r.ohne_antwort,
      dokument: { id: r.dokument_id, asn: Number(r.asn), name: r.name, geloescht: r.geloescht },
    })),
    gesamt: count?.n ?? 0,
    proSeite: PAGE_SIZE,
    wer: people.map((p) => ({ art: p.wer_art, id: p.wer_id, name: p.wer_name })),
  };
}
