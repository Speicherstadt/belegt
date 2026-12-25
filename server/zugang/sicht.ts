import { type SQL, sql } from "drizzle-orm";
import type { Scope } from "../../shared/roles.ts";
import type { AccessDateRange } from "../access/invitations.ts";
import type { Angemeldet } from "../auth.ts";
import { lockAuditLog, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { isArchiveReference, isArchiveRow } from "../documents/mail-archive.ts";

/*
 * Die eine Stelle, die entscheidet, welche Dokumente ein Zugang sieht (docs/zugaenge.md). Der Prüfer sieht die
 * Dokumente seines Zeitraums, der Mitarbeiter die seines Sichtbereichs, alle anderen alles. Liste, Suche, Zahlen,
 * ähnliche Dokumente, Ableitungen, Mail und die Middleware für /api/dokumente/:id/... (server/http/zugang.ts) fragen
 * alle hier: sichtBedingung als SQL, sichtbareIds als Menge.
 */

export type Sicht =
  | { zeitraum: AccessDateRange; bereich?: undefined }
  | { zeitraum?: undefined; bereich: Scope; nutzerId: string };

/** Die Sicht eines Zugangs; undefined heißt: sieht alles */
export function sichtVon(n: Pick<Angemeldet, "id" | "zeitraum" | "sichtbereich">): Sicht | undefined {
  if (n.zeitraum) return { zeitraum: n.zeitraum };
  if (n.sichtbereich) return { bereich: n.sichtbereich, nutzerId: n.id };
  return undefined;
}

/** Ob die Sicht etwas ausschließt; ein leerer Sichtbereich zeigt alle Dokumente (docs/zugaenge.md#mitarbeiter) */
export const isRestricted = ({ bereich }: Sicht): boolean =>
  !bereich ||
  bereich.nurEigeneMails ||
  [bereich.tags, bereich.ohneTags, bereich.dokumenttypen, bereich.korrespondenten].some((ids) => ids.length > 0);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ein Array von UUIDs als Parameter; ungültige fallen weg, die Eingabe prüft Zod schon */
const uuids = (ids: string[]) => {
  const gueltig = ids.filter((id) => UUID.test(id));
  return gueltig.length
    ? sql`array[${sql.join(
        gueltig.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`
    : sql`'{}'::uuid[]`;
};

/**
 * Für wie viele Zeilen die Bedingung gefragt wird: „many“ (Listen, Zahlen) rechnet eigene und verborgene Mails einmal
 * für das ganze Archiv aus, „few“ (einzelne Dokumente) folgt nur den Anhängen und Mails der Zeile
 */
type Rows = "many" | "few";

/**
 * Bedingung, die für die Dokument-ID in spalte wahr ist, wenn der Zugang das Dokument sieht. spalte ist immer ein
 * fester Ausdruck aus dem Code (etwa "d.id"), nie eine Eingabe. Beim Mitarbeiter:
 * - kein Tag aus ohneTags, auch nicht an einem Anhang oder in einer angehängten Mail (hiddenBy), und
 * - passend: je Art mit Einträgen mindestens einer davon (Tags, Dokumenttyp, Korrespondent), mit nurEigeneMails nie, oder
 * - ohneOrdnung und das Dokument hat weder Tag noch Typ noch Korrespondenten, oder
 * - er hat es selbst hochgeladen und es hat noch keine Ordnung (sonst verschwände es nach dem Hochladen), oder
 * - es ist eine Mail mit einer seiner Mailadressen oder ein Anhang einer solchen Mail (ownMail).
 * Eine Mail zählt nur als passend, wenn auch alles darin passt (contentsVisible); dasselbe gilt für den Zeitraum.
 * Ganze Mailarchive und Mails, in denen eines steckt, sieht keine eingeschränkte Sicht (hasMailArchive).
 * rows ändert nur den Rechenweg, nie das Ergebnis.
 */
export function sichtBedingung(spalte: string, sicht?: Sicht, rows: Rows = "many"): SQL {
  if (!sicht) return sql`true`;
  const basis = sql`(${basisBedingung(spalte, sicht)} and ${contentsVisible(spalte, sicht, rows)})`;
  const { mailadressen = [], ohneTags = [] } = sicht.bereich ?? {};
  const visible = mailadressen.length ? sql`(${basis} or ${ownMail(spalte, mailadressen, ohneTags, rows)})` : basis;
  const allowed = ohneTags.length ? sql`not ${hiddenBy(spalte, ohneTags, rows)} and ${visible}` : visible;
  return isRestricted(sicht) ? sql`(not ${hasMailArchive(spalte, rows)} and ${allowed})` : allowed;
}

const hasTag = (spalte: string, ids: string[]) =>
  sql`exists (select 1 from dokument_tags sb_t where sb_t.dokument_id = ${sql.raw(spalte)} and sb_t.tag_id = any(${uuids(ids)}))`;

/** Alle Paare aus Mail und Anhang, gleich ob der Anhang mit ihr kam oder schon im Archiv lag */
const LINKS = sql`(select mail_dokument_id as mail, anhang_dokument_id as file from mail_anhaenge
                   union all select mail_dokument_id, dokument_id from mail_verweise)`;

/**
 * Die IDs aus query, erst ausgerechnet und dann nachgeschlagen (hashed SubPlan). Ohne den Umweg über das Array
 * schätzt Postgres die Menge viel zu groß und geht sie für jede Zeile neu durch, bei 60.000 Dokumenten minutenlang
 * (Test in server/zugang/own-mails-speed.test.ts)
 */
const once = (query: SQL) => sql`(select unnest(array(${query})))`;

/**
 * Wahr, wenn die Sicht alles sieht, was in der Mail steckt, über alle Ebenen: Die Datei einer Mail (.eml) enthält ihre
 * Anhänge, auch die einer angehängten Mail und die, die schon vorher als Dokument im Archiv lagen (mail_verweise,
 * server/dokumente/doppelt.ts; docs/zugaenge.md). Ein Anhang, den die Sicht nur über eine eigene Mail sieht, zählt
 * hier nicht: Er macht eine fremde Mail nicht sichtbar. union nimmt jedes nur einmal, darum endet es auch bei einem Kreis.
 *
 * Für viele Zeilen prüft es die direkten Anhänge je Zeile; tiefer geht es nur bei Mails, die selbst an einer Mail
 * hängen: Das sind wenige, und alle, in denen etwas Unsichtbares steckt, rechnet Postgres einmal aus (once).
 * offset 0 ändert das Ergebnis nicht: Damit fragt Postgres die Anhänge je Zeile über den Index, statt „not exists“ in
 * einen Join umzuschreiben, der bei einer falschen Schätzung alle Anhänge für jede Zeile durchgeht
 */
function contentsVisible(spalte: string, sicht: Sicht, rows: Rows): SQL {
  const d = sql.raw(spalte);
  if (rows === "few")
    return sql`not exists (select 1 from ${once(sql`with recursive sb_c (id) as (
          select sb_l.file from ${LINKS} sb_l where sb_l.mail = ${d}
          union select sb_l.file from sb_c join ${LINKS} sb_l on sb_l.mail = sb_c.id)
        select id from sb_c`)} sb_x (id) where not ${basisBedingung("sb_x.id", sicht)})`;
  return sql`(not exists (select 1 from mail_anhaenge sb_ma where sb_ma.mail_dokument_id = ${d}
                     and not ${basisBedingung("sb_ma.anhang_dokument_id", sicht)} offset 0)
    and not exists (select 1 from mail_verweise sb_mv where sb_mv.mail_dokument_id = ${d}
                     and not ${basisBedingung("sb_mv.dokument_id", sicht)} offset 0)
    and ${d} not in ${once(sql`with recursive sb_n (mail, file) as materialized (
          select sb_l.mail, sb_l.file from ${LINKS} sb_l where sb_l.mail in ${once(sql`select sb_f.file from ${LINKS} sb_f`)}),
        sb_i (id) as (select sb_n.mail from sb_n where not ${basisBedingung("sb_n.file", sicht)}
          union select sb_l.mail from sb_i join ${LINKS} sb_l on sb_l.file = sb_i.id)
        select id from sb_i`)})`;
}

/** Welche Dokumente gemeint sind: Zeilen sb_t einer Tabelle, deren Spalte id das Dokument nennt */
interface Marked {
  table: SQL;
  id: SQL;
  where: SQL;
}

/**
 * Das Dokument ist ein ganzes Mailarchiv (PST, OST, MBOX) oder eine Mail, in der eines steckt: Darin liegen Mails aller
 * Personen, darum sehen es nur Zugänge ohne Einschränkung. Die Mails daraus sind einzeln archiviert
 */
export const hasMailArchive = (spalte: string, rows: Rows = "many") =>
  // Zwei Abfragen statt einer mit union: So findet Postgres ein einzelnes Dokument über die Indizes
  sql`(${contains(spalte, { table: sql`dokumente`, id: sql`sb_t.id`, where: isArchiveRow }, rows)}
    or ${contains(spalte, { table: sql`mail_verweise`, id: sql`sb_t.mail_dokument_id`, where: isArchiveReference }, rows)})`;

/** Das Dokument hat einen der Tags oder ist eine Mail, in der ein solches steckt (contains) */
const hiddenBy = (spalte: string, tags: string[], rows: Rows) =>
  contains(
    spalte,
    { table: sql`dokument_tags`, id: sql`sb_t.dokument_id`, where: sql`sb_t.tag_id = any(${uuids(tags)})` },
    rows,
  );

/**
 * Das Dokument ist eines der gemeinten oder eine Mail, in der eines steckt, auch in einer Mail als Anhang einer Mail;
 * union nimmt jede nur einmal, darum endet es auch bei einem Kreis
 */
function contains(spalte: string, { table, id, where }: Marked, rows: Rows): SQL {
  const d = sql.raw(spalte);
  return rows === "few"
    ? sql`exists (select 1 from ${once(sql`with recursive sb_h (id) as (
            select ${d} union select sb_l.file from sb_h join ${LINKS} sb_l on sb_l.mail = sb_h.id)
          select id from sb_h`)} sb_x (id) join ${table} sb_t on ${id} = sb_x.id and ${where})`
    : sql`(${d} in ${once(sql`with recursive sb_h (id) as (
          select ${id} from ${table} sb_t where ${where}
          union select sb_l.mail from sb_h join ${LINKS} sb_l on sb_l.file = sb_h.id)
        select id from sb_h`)})`;
}

/**
 * Das Dokument ist eine Mail mit einer der Adressen als Absender, „An“ oder „Cc“, oder ein Anhang einer solchen Mail,
 * die kein Tag aus excluded verbirgt. Der Umschlag zählt nicht (canSeeEnvelopes), und bei einer Mail von vor der Spalte
 * kopie nur Absender und „An“. Für viele Zeilen sucht es von den Mails aus: Ein Logo hängt an
 * Tausenden Mails, vom Dokument aus ginge es sie für jede Zeile durch
 */
function ownMail(spalte: string, addresses: string[], excluded: string[], rows: Rows): SQL {
  const d = sql.raw(spalte);
  const list = sql`array[${sql.join(
    addresses.map((a) => sql`${a}`),
    sql`, `,
  )}]::text[]`;
  const own = sql`(sb_m.von = any(${list}) or sb_m.an && ${list} or sb_m.kopie && ${list})`;
  const shown = (id: string) => (excluded.length ? sql`not ${hiddenBy(id, excluded, rows)}` : sql`true`);
  // Die Mail selbst braucht shown nicht, das prüft sichtBedingung schon für jede Zeile
  if (rows === "few")
    return sql`(exists (select 1 from mails sb_m where sb_m.dokument_id = ${d} and ${own})
      or exists (select 1 from ${once(sql`select sb_l.mail from ${LINKS} sb_l join mails sb_m on sb_m.dokument_id = sb_l.mail
                   where sb_l.file = ${d} and ${own}`)} sb_c (id) where ${shown("sb_c.id")}))`;
  return sql`(${d} in ${once(sql`with sb_own (id) as materialized (
      select sb_m.dokument_id from mails sb_m where ${own} and ${shown("sb_m.dokument_id")})
    select id from sb_own
    union select sb_a.anhang_dokument_id from sb_own join mail_anhaenge sb_a on sb_a.mail_dokument_id = sb_own.id
    union select sb_v.dokument_id from sb_own join mail_verweise sb_v on sb_v.mail_dokument_id = sb_own.id`)})`;
}

/**
 * Wahr für einen Anhang, dessen Mail die Sicht nicht sieht: Sein Suchtext enthält Absender und Betreff der Mail
 * (belegt_suchtext), die Suche darf ihn darüber nicht finden (server/dokumente/dokumente.ts)
 */
export function fremdeMail(spalte: string, sicht?: Sicht, rows: Rows = "many"): SQL {
  if (!sicht) return sql`false`;
  return sql`exists (select 1 from mail_anhaenge sb_pm where sb_pm.anhang_dokument_id = ${sql.raw(spalte)}
                      and not ${sichtBedingung("sb_pm.mail_dokument_id", sicht, rows)})`;
}

/** Ob das Dokument ein Anhang einer Mail ist, die die Sicht nicht sieht (fremdeMail) */
export async function hasHiddenMail(db: Datenbank | Tx, id: string, sicht?: Sicht): Promise<boolean> {
  if (!sicht) return false;
  const [row] = await db.execute<{ hidden: boolean }>(
    sql`select ${fremdeMail("d.id", sicht, "few")} as hidden from dokumente d where d.id = ${id}`,
  );
  return row?.hidden ?? false;
}

/** Die Bedingung für ein einzelnes Dokument, ohne Mail, Anhänge, Mailadressen und ausgeschlossene Tags */
function basisBedingung(spalte: string, sicht: Sicht): SQL {
  const d = sql.raw(spalte);
  if (sicht.zeitraum)
    return sql`(belegt_dokument_tag(${d}) between ${sicht.zeitraum.von}::date and ${sicht.zeitraum.bis}::date)`;
  const b = sicht.bereich;
  const typ = sql`exists (select 1 from dokument_dokumenttypen sb_d where sb_d.dokument_id = ${d}
                           and sb_d.dokumenttyp_id = any(${uuids(b.dokumenttypen)}))`;
  const korrespondent = sql`exists (select 1 from dokument_korrespondenten sb_k where sb_k.dokument_id = ${d}
                                     and sb_k.korrespondent_id = any(${uuids(b.korrespondenten)}))`;
  const passend = [
    ...(b.tags.length ? [hasTag(spalte, b.tags)] : []),
    ...(b.dokumenttypen.length ? [typ] : []),
    ...(b.korrespondenten.length ? [korrespondent] : []),
  ];
  const ohneOrdnung = sql`(not exists (select 1 from dokument_tags sb_ot where sb_ot.dokument_id = ${d})
       and not exists (select 1 from dokument_dokumenttypen sb_od where sb_od.dokument_id = ${d})
       and not exists (select 1 from dokument_korrespondenten sb_ok where sb_ok.dokument_id = ${d}))`;
  const selbst = sql`exists (select 1 from einlieferungen sb_e where sb_e.dokument_id = ${d}
                              and sb_e.nutzer_id = ${sicht.nutzerId})`;
  return sql`((${b.nurEigeneMails ? sql`false` : passend.length ? sql.join(passend, sql` and `) : sql`true`})
    or (${b.ohneOrdnung && !b.nurEigeneMails} and ${ohneOrdnung})
    or (${selbst} and ${ohneOrdnung}))`;
}

/** Welche der Dokumente der Zugang sieht; ohne Sicht alle, die es gibt */
export async function sichtbareIds(db: Datenbank | Tx, ids: string[], sicht?: Sicht): Promise<Set<string>> {
  const gueltig = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (!gueltig.length) return new Set();
  const zeilen = await db.execute<{ id: string }>(sql`
    select d.id from dokumente d where d.id = any(${uuids(gueltig)}) and ${sichtBedingung("d.id", sicht, "few")}`);
  return new Set([...zeilen].map((z) => z.id));
}

/** Meldung, wenn ein Mitarbeiter ein Dokument aus seinem eigenen Sichtbereich schieben würde */
export const AUS_DEM_SICHTBEREICH =
  "Danach läge das Dokument außerhalb deines Sichtbereichs; diese Änderung kann nur der Inhaber vornehmen.";

/** Meldung, wenn ein Mitarbeiter beim Einordnen einen Korrespondenten nennt, der nicht in seiner Liste steht */
export const NEUER_KORRESPONDENT = "Dieser Korrespondent steht nicht in deiner Liste; neue legt nur der Inhaber an.";

/** Fehler, den die Routen als 409 melden: Die Änderung darf nur der Inhaber vornehmen */
export const nurFuerInhaber = (meldung: string) => Object.assign(new Error(meldung), { sichtbereich: true });

/** Meldung, wenn eine Änderung an einem Anhang eine Mail zeigen würde, die der Mitarbeiter bisher nicht sieht */
export const OEFFNET_MAIL =
  "Danach würdest du eine Mail sehen, die nicht in deinem Sichtbereich liegt; diese Änderung kann nur der Inhaber vornehmen.";

/** Die sichtbaren unter allen Mails, in denen das Dokument steckt; die Sicht auf andere ändert sein Ordnen nicht */
async function visibleMailsWith(tx: Tx, id: string, sicht: Sicht): Promise<Set<string>> {
  const rows = await tx.execute<{ id: string }>(sql`
    select m.id from ${once(sql`with recursive sb_u (id) as (
        select sb_l.mail from ${LINKS} sb_l where sb_l.file = ${id}::uuid
        union select sb_l.mail from sb_u join ${LINKS} sb_l on sb_l.file = sb_u.id)
      select id from sb_u`)} m (id)
     where ${sichtBedingung("m.id", sicht, "few")}`);
  return new Set([...rows].map((r) => r.id));
}

/**
 * Jede Änderung eines Mitarbeiters an der Ordnung eines Dokuments läuft hierüber: Danach muss er das Dokument noch
 * sehen, und keine Mail, in der es steckt, darf neu sichtbar werden. Sonst wirft es, und die Transaktion rollt zurück.
 * Ohne Sichtbereich (Inhaber, Programme) nur die Änderung. Die Sperre des Audit-Logs nimmt jede Änderung ohnehin; hier
 * schon vorher, damit zwischen dem Blick davor und dem danach keine andere abschließt, und für alle in derselben
 * Reihenfolge (lockAuditLog).
 */
export async function changeWithinScope<T>(tx: Tx, id: string, sicht: Sicht | undefined, change: () => Promise<T>) {
  await lockAuditLog(tx);
  if (!sicht?.bereich) return change();
  const before = await visibleMailsWith(tx, id, sicht);
  const result = await change();
  if (!(await sichtbareIds(tx, [id], sicht)).has(id)) throw nurFuerInhaber(AUS_DEM_SICHTBEREICH);
  const after = await visibleMailsWith(tx, id, sicht);
  if ([...after].some((mail) => !before.has(mail))) throw nurFuerInhaber(OEFFNET_MAIL);
  return result;
}

export const istSichtbereichsFehler = (err: unknown): err is Error =>
  err instanceof Error && "sichtbereich" in err && err.sichtbereich === true;
