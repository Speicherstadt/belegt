import { type SQL, sql } from "drizzle-orm";
import type { Scope } from "../../shared/roles.ts";
import type { Angemeldet } from "../auth.ts";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import type { Zeitraum } from "../zugang/einladungen.ts";

/*
 * Die eine Stelle, die entscheidet, welche Dokumente ein Zugang sieht (docs/zugaenge.md). Der Prüfer sieht die
 * Dokumente seines Zeitraums, der Mitarbeiter die seines Sichtbereichs, alle anderen alles. Liste, Suche, Zahlen,
 * ähnliche Dokumente, Ableitungen, Mail und die Middleware für /api/dokumente/:id/... (server/http/zugang.ts) fragen
 * alle hier: visibleDocumentCondition als SQL, listVisibleDocumentIds als Menge.
 */

export type DocumentVisibility =
  | { dateRange: Zeitraum; scope?: undefined }
  | { dateRange?: undefined; scope: Scope; userId: string };

/** Die Sicht eines Zugangs; undefined heißt: sieht alles */
export function documentVisibilityFor(
  n: Pick<Angemeldet, "id" | "zeitraum" | "sichtbereich">,
): DocumentVisibility | undefined {
  if (n.zeitraum) return { dateRange: n.zeitraum };
  if (n.sichtbereich) return { scope: n.sichtbereich, userId: n.id };
  return undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ein Array von UUIDs als Parameter; ungültige fallen weg, die Eingabe prüft Zod schon */
const uuids = (ids: string[]) => {
  const validIds = ids.filter((id) => UUID.test(id));
  return validIds.length
    ? sql`array[${sql.join(
        validIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`
    : sql`'{}'::uuid[]`;
};

/**
 * Bedingung, die für die Dokument-ID in column wahr ist, wenn der Zugang das Dokument sieht. column ist immer ein
 * fester Ausdruck aus dem Code (etwa "d.id"), nie eine Eingabe. Beim Mitarbeiter:
 * - kein Tag aus ohneTags, und
 * - passend: je Art mit Einträgen mindestens einer davon (Tags, Dokumenttyp, Korrespondent), oder
 * - ohneOrdnung und das Dokument hat weder Tag noch Typ noch Korrespondenten, oder
 * - er hat es selbst hochgeladen und es hat noch keine Ordnung (sonst verschwände es nach dem Hochladen).
 */
export function visibleDocumentCondition(column: string, visibility?: DocumentVisibility): SQL {
  if (!visibility) return sql`true`;
  // Mail und Anhänge nur gemeinsam: Die Datei einer Mail (.eml) enthält ihre Anhänge, also sieht eine eingeschränkte
  // Sicht die Mail nur, wenn sie jeden ihrer Anhänge sieht (docs/zugaenge.md), auch die, die schon vorher als Dokument
  // im Archiv lagen (mail_verweise, server/dokumente/doppelt.ts)
  return sql`(${baseVisibilityCondition(column, visibility)}
    and not exists (select 1 from mail_anhaenge sb_ma where sb_ma.mail_dokument_id = ${sql.raw(column)}
                     and not ${baseVisibilityCondition("sb_ma.anhang_dokument_id", visibility)})
    and not exists (select 1 from mail_verweise sb_mv where sb_mv.mail_dokument_id = ${sql.raw(column)}
                     and not ${baseVisibilityCondition("sb_mv.dokument_id", visibility)}))`;
}

/**
 * Wahr für einen Anhang, dessen Mail die Sicht nicht sieht: Sein Suchtext enthält Absender und Betreff der Mail
 * (belegt_suchtext), die Suche darf ihn darüber nicht finden (server/dokumente/dokumente.ts)
 */
export function hasHiddenParentMail(column: string, visibility?: DocumentVisibility): SQL {
  if (!visibility) return sql`false`;
  return sql`exists (select 1 from mail_anhaenge sb_pm where sb_pm.anhang_dokument_id = ${sql.raw(column)}
                      and not ${visibleDocumentCondition("sb_pm.mail_dokument_id", visibility)})`;
}

/** Die Bedingung für ein einzelnes Dokument, ohne Mail und Anhänge */
function baseVisibilityCondition(column: string, visibility: DocumentVisibility): SQL {
  const d = sql.raw(column);
  if (visibility.dateRange)
    return sql`(belegt_dokument_tag(${d}) between ${visibility.dateRange.von}::date and ${visibility.dateRange.bis}::date)`;
  const b = visibility.scope;
  const hasTag = (ids: string[]) =>
    sql`exists (select 1 from dokument_tags sb_t where sb_t.dokument_id = ${d} and sb_t.tag_id = any(${uuids(ids)}))`;
  const hasDocumentType = sql`exists (select 1 from dokument_dokumenttypen sb_d where sb_d.dokument_id = ${d}
                           and sb_d.dokumenttyp_id = any(${uuids(b.dokumenttypen)}))`;
  const hasCorrespondent = sql`exists (select 1 from dokument_korrespondenten sb_k where sb_k.dokument_id = ${d}
                                     and sb_k.korrespondent_id = any(${uuids(b.korrespondenten)}))`;
  const matchingConditions = [
    ...(b.tags.length ? [hasTag(b.tags)] : []),
    ...(b.dokumenttypen.length ? [hasDocumentType] : []),
    ...(b.korrespondenten.length ? [hasCorrespondent] : []),
  ];
  const hasNoOrganization = sql`(not exists (select 1 from dokument_tags sb_ot where sb_ot.dokument_id = ${d})
       and not exists (select 1 from dokument_dokumenttypen sb_od where sb_od.dokument_id = ${d})
       and not exists (select 1 from dokument_korrespondenten sb_ok where sb_ok.dokument_id = ${d}))`;
  const uploadedByUser = sql`exists (select 1 from einlieferungen sb_e where sb_e.dokument_id = ${d}
                              and sb_e.nutzer_id = ${visibility.userId})`;
  return sql`(${b.ohneTags.length ? sql`not ${hasTag(b.ohneTags)}` : sql`true`}
    and ((${matchingConditions.length ? sql.join(matchingConditions, sql` and `) : sql`true`})
         or (${b.ohneOrdnung} and ${hasNoOrganization})
         or (${uploadedByUser} and ${hasNoOrganization})))`;
}

/** Welche der Dokumente der Zugang sieht; ohne Sicht alle, die es gibt */
export async function listVisibleDocumentIds(
  db: Datenbank | Tx,
  ids: string[],
  visibility?: DocumentVisibility,
): Promise<Set<string>> {
  const validIds = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (!validIds.length) return new Set();
  const rows = await db.execute<{ id: string }>(sql`
    select d.id from dokumente d where d.id = any(${uuids(validIds)}) and ${visibleDocumentCondition("d.id", visibility)}`);
  return new Set([...rows].map((z) => z.id));
}

/** Meldung, wenn ein Mitarbeiter ein Dokument aus seinem eigenen Sichtbereich schieben würde */
export const OUTSIDE_DOCUMENT_SCOPE =
  "Danach läge das Dokument außerhalb deines Sichtbereichs; diese Änderung kann nur der Inhaber vornehmen.";

/** Meldung, wenn ein Mitarbeiter beim Einordnen einen Korrespondenten nennt, den es in der Liste nicht gibt */
export const CORRESPONDENT_REQUIRES_OWNER = "Diesen Korrespondenten gibt es nicht; neue legt nur der Inhaber an.";

/** Fehler, den die Routen als 409 melden: Die Änderung darf nur der Inhaber vornehmen */
export const ownerRequired = (message: string) => Object.assign(new Error(message), { documentScope: true });

/**
 * Am Ende einer Änderung in derselben Transaktion: Sieht der Mitarbeiter das Dokument danach nicht mehr, wirft sie, und
 * die Transaktion rollt zurück. Ohne Sichtbereich (Inhaber, Programme) nichts. Zwei gleichzeitige Änderungen prüft sie
 * nacheinander, weil jede vorher ins Audit-Log schreibt und dessen Sperre (belegt.audit_chain) bis zum Ende der
 * Transaktion hält; ohne Änderung gibt es nichts zu prüfen (Test in server/ordnung/sammeln.test.ts).
 */
export async function ensureDocumentRemainsVisible(tx: Tx, id: string, visibility?: DocumentVisibility): Promise<void> {
  if (!visibility?.scope) return;
  if (!(await listVisibleDocumentIds(tx, [id], visibility)).has(id)) throw ownerRequired(OUTSIDE_DOCUMENT_SCOPE);
}

export const isDocumentScopeError = (err: unknown): err is Error =>
  err instanceof Error && "documentScope" in err && err.documentScope === true;
