import { type SQL, sql } from "drizzle-orm";
import type { Scope } from "../../shared/roles.ts";
import type { AccessDateRange } from "../access/invitations.ts";
import type { Angemeldet } from "../auth.ts";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";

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
 * Bedingung, die für die Dokument-ID in spalte wahr ist, wenn der Zugang das Dokument sieht. spalte ist immer ein
 * fester Ausdruck aus dem Code (etwa "d.id"), nie eine Eingabe. Beim Mitarbeiter:
 * - kein Tag aus ohneTags, und
 * - passend: je Art mit Einträgen mindestens einer davon (Tags, Dokumenttyp, Korrespondent), mit nurEigeneMails nie, oder
 * - ohneOrdnung und das Dokument hat weder Tag noch Typ noch Korrespondenten, oder
 * - er hat es selbst hochgeladen und es hat noch keine Ordnung (sonst verschwände es nach dem Hochladen), oder
 * - es ist eine Mail mit einer seiner Mailadressen oder ein Anhang einer solchen Mail (ownMail).
 */
export function sichtBedingung(spalte: string, sicht?: Sicht): SQL {
  if (!sicht) return sql`true`;
  // Mail und Anhänge nur gemeinsam: Die Datei einer Mail (.eml) enthält ihre Anhänge, also sieht eine eingeschränkte
  // Sicht die Mail nur, wenn sie jeden ihrer Anhänge sieht (docs/zugaenge.md), auch die, die schon vorher als Dokument
  // im Archiv lagen (mail_verweise, server/dokumente/doppelt.ts). Ein Anhang, den er nur über eine eigene Mail sieht,
  // zählt hier nicht: Er macht eine fremde Mail nicht sichtbar
  const basis = sql`(${basisBedingung(spalte, sicht)}
    and not exists (select 1 from mail_anhaenge sb_ma where sb_ma.mail_dokument_id = ${sql.raw(spalte)}
                     and not ${basisBedingung("sb_ma.anhang_dokument_id", sicht)})
    and not exists (select 1 from mail_verweise sb_mv where sb_mv.mail_dokument_id = ${sql.raw(spalte)}
                     and not ${basisBedingung("sb_mv.dokument_id", sicht)}))`;
  const addresses = sicht.bereich?.mailadressen ?? [];
  return addresses.length ? sql`(${basis} or ${ownMail(spalte, addresses, sicht.bereich!.ohneTags)})` : basis;
}

const hasTag = (spalte: string, ids: string[]) =>
  sql`exists (select 1 from dokument_tags sb_t where sb_t.dokument_id = ${sql.raw(spalte)} and sb_t.tag_id = any(${uuids(ids)}))`;

/**
 * Das Dokument ist eine Mail mit einer der Adressen als Absender, „An“ oder „Cc“, oder ein Anhang einer solchen Mail.
 * Ein Tag aus excluded an der Mail oder einem ihrer Anhänge verbirgt sie, denn die .eml enthält alles. Der Umschlag
 * zählt nicht (canSeeEnvelopes), und bei einer Mail von vor der Spalte kopie nur Absender und „An“
 */
function ownMail(spalte: string, addresses: string[], excluded: string[]): SQL {
  const d = sql.raw(spalte);
  const list = sql`array[${sql.join(
    addresses.map((a) => sql`${a}`),
    sql`, `,
  )}]::text[]`;
  const allowed = (id: string) =>
    excluded.length
      ? sql`not ${hasTag(id, excluded)}
        and not exists (select 1 from mail_anhaenge sb_xa where sb_xa.mail_dokument_id = ${sql.raw(id)}
                         and ${hasTag("sb_xa.anhang_dokument_id", excluded)})
        and not exists (select 1 from mail_verweise sb_xv where sb_xv.mail_dokument_id = ${sql.raw(id)}
                         and ${hasTag("sb_xv.dokument_id", excluded)})`
      : sql`true`;
  const own = sql`(sb_m.von = any(${list}) or sb_m.an && ${list} or sb_m.kopie && ${list})`;
  const attached = (link: SQL, id: string) =>
    sql`exists (select 1 from ${link} join mails sb_m on sb_m.dokument_id = sb_o.mail_dokument_id
                 where ${sql.raw(id)} = ${d} and ${own} and ${allowed("sb_m.dokument_id")})`;
  return sql`(${allowed(spalte)} and (
    exists (select 1 from mails sb_m where sb_m.dokument_id = ${d} and ${own})
    or ${attached(sql`mail_anhaenge sb_o`, "sb_o.anhang_dokument_id")}
    or ${attached(sql`mail_verweise sb_o`, "sb_o.dokument_id")}))`;
}

/**
 * Wahr für einen Anhang, dessen Mail die Sicht nicht sieht: Sein Suchtext enthält Absender und Betreff der Mail
 * (belegt_suchtext), die Suche darf ihn darüber nicht finden (server/dokumente/dokumente.ts)
 */
export function fremdeMail(spalte: string, sicht?: Sicht): SQL {
  if (!sicht) return sql`false`;
  return sql`exists (select 1 from mail_anhaenge sb_pm where sb_pm.anhang_dokument_id = ${sql.raw(spalte)}
                      and not ${sichtBedingung("sb_pm.mail_dokument_id", sicht)})`;
}

/** Die Bedingung für ein einzelnes Dokument, ohne Mail, Anhänge und Mailadressen */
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
  return sql`(${b.ohneTags.length ? sql`not ${hasTag(spalte, b.ohneTags)}` : sql`true`}
    and ((${b.nurEigeneMails ? sql`false` : passend.length ? sql.join(passend, sql` and `) : sql`true`})
         or (${b.ohneOrdnung && !b.nurEigeneMails} and ${ohneOrdnung})
         or (${selbst} and ${ohneOrdnung})))`;
}

/** Welche der Dokumente der Zugang sieht; ohne Sicht alle, die es gibt */
export async function sichtbareIds(db: Datenbank | Tx, ids: string[], sicht?: Sicht): Promise<Set<string>> {
  const gueltig = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (!gueltig.length) return new Set();
  const zeilen = await db.execute<{ id: string }>(sql`
    select d.id from dokumente d where d.id = any(${uuids(gueltig)}) and ${sichtBedingung("d.id", sicht)}`);
  return new Set([...zeilen].map((z) => z.id));
}

/** Meldung, wenn ein Mitarbeiter ein Dokument aus seinem eigenen Sichtbereich schieben würde */
export const AUS_DEM_SICHTBEREICH =
  "Danach läge das Dokument außerhalb deines Sichtbereichs; diese Änderung kann nur der Inhaber vornehmen.";

/** Meldung, wenn ein Mitarbeiter beim Einordnen einen Korrespondenten nennt, den es in der Liste nicht gibt */
export const NEUER_KORRESPONDENT = "Diesen Korrespondenten gibt es nicht; neue legt nur der Inhaber an.";

/** Fehler, den die Routen als 409 melden: Die Änderung darf nur der Inhaber vornehmen */
export const nurFuerInhaber = (meldung: string) => Object.assign(new Error(meldung), { sichtbereich: true });

/**
 * Am Ende einer Änderung in derselben Transaktion: Sieht der Mitarbeiter das Dokument danach nicht mehr, wirft sie, und
 * die Transaktion rollt zurück. Ohne Sichtbereich (Inhaber, Programme) nichts. Zwei gleichzeitige Änderungen prüft sie
 * nacheinander, weil jede vorher ins Audit-Log schreibt und dessen Sperre (belegt.audit_chain) bis zum Ende der
 * Transaktion hält; ohne Änderung gibt es nichts zu prüfen (Test in server/ordnung/sammeln.test.ts).
 */
export async function imSichtbereichBleiben(tx: Tx, id: string, sicht?: Sicht): Promise<void> {
  if (!sicht?.bereich) return;
  if (!(await sichtbareIds(tx, [id], sicht)).has(id)) throw nurFuerInhaber(AUS_DEM_SICHTBEREICH);
}

export const istSichtbereichsFehler = (err: unknown): err is Error =>
  err instanceof Error && "sichtbereich" in err && err.sichtbereich === true;
