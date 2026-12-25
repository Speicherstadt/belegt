import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Classification, Hold } from "../../shared/api/documents.ts";
import type { RetentionOverview, RetentionPreview } from "../../shared/api/operations.ts";
import { RETENTION_KINDS, type RetentionKind, retentionEnd, statutoryYears } from "../../shared/retention.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { runWithoutJit } from "../db/run-without-jit.ts";
import { einordnungen, sperren } from "../db/schema.ts";
import { changeWithinScope, NEUER_KORRESPONDENT, nurFuerInhaber, type Sicht } from "../zugang/sicht.ts";
import { korrespondentMitNamen, korrespondentSetzen, listedCorrespondent } from "./korrespondent-setzen.ts";
import { extensionOver } from "./retention-extension.ts";

export { RETENTION_KINDS as ARTEN };

/** Die Arten mit gesetzlicher Frist (§ 147 Abs. 3 AO) */
const GESETZLICH: RetentionKind[] = RETENTION_KINDS.filter((art) => statutoryYears(art) !== null);

const Datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const EinordnungEingabe = z.object({
  art: z.enum(RETENTION_KINDS),
  entstanden: Datum,
  freiwilligBis: Datum.optional(),
  titel: z.string().trim().max(300).optional(),
  korrespondent: z.string().trim().max(300).optional(),
});
export type EinordnungEingabe = z.infer<typeof EinordnungEingabe>;

/** Was die Fristvorschau braucht: dieselben Felder und Regeln wie die Einordnung */
export const FristVorschauEingabe = EinordnungEingabe.pick({ art: true, entstanden: true, freiwilligBis: true });
export type FristVorschauEingabe = z.infer<typeof FristVorschauEingabe>;

export type Einordnung = Classification;

/**
 * Ordnet ein Dokument ein: Die Frist rechnet shared/retention.ts (§ 147 AO), gespeichert wird sie mit, damit sie
 * versiegelt ist und sich abfragen lässt. Eine neue Einordnung ersetzt die alte nicht, sie kommt dazu. Ein
 * Korrespondent kommt in die Liste (vorhandene Schreibweise ohne Groß- und Kleinschreibung, sonst neu) und wird dem
 * Dokument zugeordnet; die Einordnung hält seinen Namen fest, wie er beim Einordnen hieß. Ohne Korrespondent bleibt
 * die Zuordnung, wie sie ist.
 */
export function einordnen(
  db: Datenbank,
  dokumentId: string,
  eingabe: EinordnungEingabe,
  akteur: string,
  /** Die Sicht eines Mitarbeiters: Läge das Dokument danach außerhalb, wird nichts eingeordnet */
  sicht?: Sicht,
): Promise<Einordnung> {
  return mitAkteur(db, akteur, (tx) =>
    changeWithinScope(tx, dokumentId, sicht, () => einordnenIn(tx, dokumentId, eingabe, sicht)),
  );
}

/**
 * Wie einordnen, in einer laufenden Transaktion mit Akteur (Sammelbearbeitung). Mit dem Sichtbereich eines Mitarbeiters
 * nur Korrespondenten aus seiner Liste: Listen ändert nur der Inhaber (docs/zugaenge.md).
 */
export async function einordnenIn(
  tx: Tx,
  dokumentId: string,
  eingabe: EinordnungEingabe,
  sicht?: Sicht,
): Promise<Einordnung> {
  // Institute unter Aufsicht bewahren Buchungsbelege zehn Jahre auf (Art. 97 § 19a Abs. 3 EGAO)
  const [betrieb] = await tx.execute<{ aufsicht: boolean }>(sql`select aufsicht from einstellungen where id = 1`);
  const frist = retentionEnd(eingabe.art, eingabe.entstanden, {
    freiwilligBis: eingabe.freiwilligBis,
    aufsicht: betrieb?.aufsicht ?? false,
  });
  const name = eingabe.korrespondent?.trim();
  const korrespondent = !name
    ? null
    : sicht?.bereich
      ? await listedCorrespondent(tx, name, sicht, dokumentId)
      : await korrespondentMitNamen(tx, name);
  // Das Formular schickt den Namen aus der letzten Einordnung mit, auch wenn ihn das Dokument nicht mehr hat: Er bleibt
  const kept = name && !korrespondent ? ((await aktuelle(tx, dokumentId))?.korrespondent ?? null) : null;
  if (name && !korrespondent && kept?.toLowerCase() !== name.toLowerCase()) throw nurFuerInhaber(NEUER_KORRESPONDENT);
  const [neu] = await tx
    .insert(einordnungen)
    .values({
      dokumentId,
      art: eingabe.art,
      entstanden: eingabe.entstanden,
      fristBis: frist.bis,
      titel: eingabe.titel || null,
      korrespondent: korrespondent?.name ?? kept,
    })
    .returning();
  if (korrespondent) await korrespondentSetzen(tx, dokumentId, korrespondent.id);
  return neu!;
}

export type FristVorschau = RetentionPreview;

/**
 * Was beim Einordnen herauskäme, ohne etwas zu speichern: Frist, Jahre und, wenn `sperrenPruefen`, ob `entstanden`
 * in einer offenen Sperre liegt (Mitarbeiter sehen nie Sperren, docs/zugaenge.md). `aufsicht` liest der Server wie
 * beim Einordnen aus den Einstellungen.
 */
export async function fristVorschau(
  db: Datenbank,
  eingabe: FristVorschauEingabe,
  { sperrenPruefen }: { sperrenPruefen: boolean },
): Promise<FristVorschau> {
  const [betrieb] = await db.execute<{ aufsicht: boolean }>(sql`select aufsicht from einstellungen where id = 1`);
  const aufsicht = betrieb?.aufsicht ?? false;
  const frist = retentionEnd(eingabe.art, eingabe.entstanden, { freiwilligBis: eingabe.freiwilligBis, aufsicht });
  const jahre = statutoryYears(eingabe.art, { aufsicht });
  if (!sperrenPruefen) return { ...frist, jahre };
  const [zeile] = await db.execute<{ gesperrt: boolean }>(
    sql`select exists (select 1 from sperren s where s.aufgehoben_am is null and ${eingabe.entstanden}::date between s.von and s.bis) as gesperrt`,
  );
  return { ...frist, jahre, gesperrt: zeile?.gesperrt ?? false };
}

export async function aktuelle(db: Datenbank | Tx, dokumentId: string): Promise<Einordnung | null> {
  const [e] = await db
    .select()
    .from(einordnungen)
    .where(eq(einordnungen.dokumentId, dokumentId))
    .orderBy(desc(einordnungen.erstelltAm), desc(einordnungen.id))
    .limit(1);
  return e ?? null;
}

export const Gruppe = z.enum([
  "alle",
  "offen",
  "pflicht",
  "freiwillig",
  "frei",
  "loeschbar",
  "geloescht",
  "erechnung_ungueltig",
]);
export type Gruppe = z.infer<typeof Gruppe>;

const geloescht = sql`exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;
/**
 * SQL: Eine offene Sperre liegt über dem Dokument, auch über einem früheren Datum (belegt_gesperrte_dokumente, dieselbe
 * Regel wie beim Löschen); d ist die Zeile aus dokumente
 */
export const underHold = sql`d.id in (select g.id from belegt_gesperrte_dokumente() g(id))`;

/**
 * SQL-Bedingung für eine Gruppe; d ist die Zeile aus dokumente, e ihre neueste Einordnung (oder NULL). Gelöschte
 * Dokumente zeigt nur die Gruppe „geloescht“.
 */
export function gruppenBedingung(gruppe: Gruppe, heute: string) {
  if (gruppe === "geloescht") return geloescht;
  return sql`not ${geloescht} and ${gruppenOhneGeloescht(gruppe, heute)}`;
}

function gruppenOhneGeloescht(gruppe: Exclude<Gruppe, "geloescht">, heute: string) {
  switch (gruppe) {
    case "loeschbar":
      return sql`e.id is not null and (e.art = 'frei' or e.frist_bis < ${heute}::date) and not ${underHold} and ${extensionOver(heute)}`;
    case "alle":
      return sql`true`;
    case "offen":
      return sql`e.id is null`;
    case "pflicht":
      return sql`e.art in (${sql.join(
        GESETZLICH.map((a) => sql`${a}`),
        sql`, `,
      )})`;
    case "freiwillig":
      return sql`e.art = 'freiwillig'`;
    case "frei":
      return sql`e.art = 'frei'`;
    // Vom KoSIT-Validator abgelehnt (server/erechnung/pruefung.ts)
    case "erechnung_ungueltig":
      return sql`exists (select 1 from erechnung_pruefungen p where p.dokument_id = d.id and not p.gueltig)`;
  }
}

export type Sperre = Hold;

export const SperreEingabe = z
  .object({ grund: z.string().trim().min(1).max(500), von: Datum, bis: Datum })
  .refine((s) => s.von <= s.bis, {
    message: "„von“ liegt nach „bis“",
  });

export async function sperreAnlegen(
  db: Datenbank,
  eingabe: z.infer<typeof SperreEingabe>,
  akteur: string,
): Promise<Sperre> {
  const [neu] = await mitAkteur(db, akteur, (tx) => tx.insert(sperren).values(eingabe).returning());
  return neu!;
}

export async function sperreAufheben(db: Datenbank, id: string, akteur: string): Promise<Sperre | null> {
  const [s] = await mitAkteur(db, akteur, (tx) =>
    tx
      .update(sperren)
      .set({ aufgehobenAm: new Date() })
      .where(and(eq(sperren.id, id), isNull(sperren.aufgehobenAm)))
      .returning(),
  );
  return s ?? null;
}

export function sperrenListen(db: Datenbank): Promise<Sperre[]> {
  return db.select().from(sperren).orderBy(desc(sperren.angelegtAm));
}

export type Uebersicht = RetentionOverview;

/**
 * Zahlen für die Seite Fristen. Gesperrt: laut einer Einordnung im Zeitraum einer offenen Sperre entstanden. Löschbar: Frist abgelaufen
 * (oder frei), nicht gesperrt und nicht mehr verlängert; gelöscht wird trotzdem nur nach Bestätigung (§ 147 Abs. 3 Satz 5 AO).
 */
export async function uebersicht(db: Datenbank, heute: string): Promise<Uebersicht> {
  const zeilen = await runWithoutJit<{ art: string | null; anzahl: string; gesperrt: string; loeschbar: string }>(
    db,
    sql`
    with aktuell as (
      select d.id, e.art, e.entstanden, e.frist_bis,
             exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null) as geloescht,
             ${underHold} as gesperrt,
             ${extensionOver(heute)} as unverlaengert
        from dokumente d
        left join lateral (select * from einordnungen x where x.dokument_id = d.id order by x.erstellt_am desc, x.id desc limit 1) e on true
    )
    select art, count(*) as anzahl,
           count(*) filter (where gesperrt) as gesperrt,
           count(*) filter (where art is not null and not gesperrt and unverlaengert and (frist_bis is null or frist_bis < ${heute}::date)) as loeschbar
      from aktuell where not geloescht group by art`,
  );
  const jeArt: Record<string, number> = {};
  let gesamt = 0;
  let offen = 0;
  let gesperrt = 0;
  let loeschbar = 0;
  for (const z of zeilen) {
    const n = Number(z.anzahl);
    gesamt += n;
    gesperrt += Number(z.gesperrt);
    loeschbar += Number(z.loeschbar);
    if (z.art === null) offen = n;
    else jeArt[z.art] = n;
  }
  return { gesamt, offen, jeArt, gesperrt, loeschbar };
}
