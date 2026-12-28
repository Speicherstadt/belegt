import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { keptUntil } from "../einordnung/retention-extension.ts";
import { COMPANY_PROVIDERS, type CompanyProvider } from "../mail/company-providers.ts";
import { ANBIETER } from "../mail/oauth.ts";
import { backupState } from "../operations/backup.ts";
import { letztePruefung } from "../pruefung/kette.ts";
import type { Anlaesse, Anlass } from "./einstellungen.ts";

/*
 * Was gemeldet wird, je Anlass (docs/benachrichtigungen.md#benachrichtigungen). Datensparsam: Zahlen, Namen von Postfächern und
 * Workflows, die der Inhaber selbst vergeben hat, Archivnummern; nie Titel, Dateinamen, Absender oder Text von Dokumenten.
 * Jede Meldung trägt einen Zustand: Dieselbe Meldung im selben Zustand geht höchstens einmal je Abstand hinaus
 * (benachrichtigen.ts), ein neuer Zustand sofort.
 */

export interface Meldung {
  anlass: Anlass;
  zustand: string;
  betreff: string;
  zeilen: string[];
  /** Seite von Belegt, auf die der Link zeigt */
  pfad: string;
  /** Nur diese Empfänger statt der eingestellten (Löschanträge an die, die bestätigen dürfen) */
  empfaenger?: string[];
  /** Abstand für dieselbe Meldung im selben Zustand, Vorgabe ein Tag */
  abstandStunden?: number;
}

export interface Lage {
  jetzt: Date;
  /** Heutiger Tag in Deutschland, JJJJ-MM-TT */
  heute: string;
}

const zeit = (d: Date | string) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(
    new Date(d),
  );
const kurz = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const asnListe = (asns: number[], mehr: number) =>
  `ASN ${asns.join(", ")}${mehr > asns.length ? ` und ${mehr - asns.length} weitere` : ""}`;

const geloescht = sql`exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;

async function backup(db: Database, { tage }: Anlaesse["backup"], { jetzt }: Lage): Promise<Meldung[]> {
  const stand = await backupState(db, jetzt);
  const meldungen: Meldung[] = stand.fehlgeschlagen.map(({ art, lauf }) => ({
    anlass: "backup",
    zustand: `fehler:${art}:${lauf.am}`,
    betreff: art === "backup" ? "Belegt: Sicherung fehlgeschlagen" : "Belegt: Test-Restore fehlgeschlagen",
    zeilen: [
      `${art === "backup" ? "Die Sicherung" : "Der Test-Restore"} am ${zeit(lauf.am)} ist fehlgeschlagen.`,
      ...(lauf.meldung ? [`Meldung: ${lauf.meldung.slice(0, 300)}`] : []),
    ],
    pfad: "/",
  }));
  // Ohne jeden Lauf ist keine Sicherung eingerichtet; das sagt die Startseite, nicht täglich eine Mail
  const letztes = stand.letztesBackup?.am;
  const alt = letztes ? jetzt.getTime() - new Date(letztes).getTime() > tage * 86_400_000 : stand.zustand !== "keins";
  if (stand.zustand !== "keins" && alt)
    meldungen.push({
      anlass: "backup",
      zustand: `veraltet:${letztes ?? "nie"}`,
      betreff: "Belegt: keine aktuelle Sicherung",
      zeilen: [
        letztes
          ? `Das letzte erfolgreiche Backup war am ${zeit(letztes)}, vor mehr als ${tage} Tagen.`
          : "Es gibt noch kein erfolgreiches Backup.",
      ],
      pfad: "/",
    });
  return meldungen;
}

/**
 * Firmenpostfächer (server/mail/company-mailboxes.ts), die beim Anbieter dazukamen oder verschwanden, bis der Inhaber
 * den Hinweis bestätigt, und ein Abgleich, der seit Tagen scheitert. Nur Zahlen: Namen und Adressen stehen in Belegt
 */
async function firmenpostfaecher(db: Database, tage: number, jetzt: Date): Promise<Meldung[]> {
  const offen = await db.execute<{ id: string; weg: boolean; anbieter: CompanyProvider }>(sql`
    select p.id, p.verschwunden_am is not null as weg, z.anbieter
      from firmenpostfaecher p join firmenzugaenge z on z.id = p.zugang_id
     where not p.gesehen order by p.id`);
  const veraltet = await db.execute<{
    id: string;
    anbieter: CompanyProvider;
    abgeglichen_am: Date;
    letzter_fehler: string | null;
  }>(sql`
    select id, anbieter, abgeglichen_am, letzter_fehler from firmenzugaenge
     where abgeglichen_am < ${new Date(jetzt.getTime() - (tage + 1) * 86_400_000).toISOString()}::timestamptz
     order by anbieter`);
  const zahl = (n: number) => `${n} Postf${n === 1 ? "ach" : "ächer"}`;
  const geaendert = ANBIETER.flatMap((anbieter): Meldung[] => {
    const hier = offen.filter((p) => p.anbieter === anbieter);
    if (!hier.length) return [];
    const weg = hier.filter((p) => p.weg).length;
    const neu = hier.length - weg;
    const { name } = COMPANY_PROVIDERS[anbieter];
    return [
      {
        anlass: "postfach",
        zustand: `firma:${kurz(JSON.stringify(hier.map((p) => [p.id, p.weg])))}`,
        betreff: `Belegt: Postfächer in ${name} haben sich geändert`,
        zeilen: [
          ...(neu ? [`Neu in ${name}: ${zahl(neu)}. Belegt archiviert erst, wenn du unter Quellen auswählst.`] : []),
          ...(weg ? [`Nicht mehr in ${name}: ${zahl(weg)}. Was schon archiviert ist, bleibt im Archiv.`] : []),
        ],
        pfad: "/quellen",
        abstandStunden: 7 * 24,
      },
    ];
  });
  return [
    ...geaendert,
    ...veraltet.map(
      (z): Meldung => ({
        anlass: "postfach",
        zustand: `firma-abgleich:${z.id}`,
        betreff: `Belegt: Liste der Postfächer aus ${COMPANY_PROVIDERS[z.anbieter].name} nicht abgeglichen`,
        zeilen: [
          `Die Liste der Postfächer wurde seit ${zeit(z.abgeglichen_am)} nicht abgeglichen; neue Postfächer meldet Belegt so nicht.`,
          ...(z.letzter_fehler ? [`Letzter Fehler: ${z.letzter_fehler.slice(0, 300)}`] : []),
        ],
        pfad: "/quellen",
      }),
    ),
  ];
}

async function postfach(db: Database, { tage }: Anlaesse["postfach"], { jetzt }: Lage): Promise<Meldung[]> {
  const grenze = new Date(jetzt.getTime() - tage * 86_400_000);
  const alt = await db.execute<{
    id: string;
    name: string;
    letzter_erfolg: Date | null;
    letzter_fehler: string | null;
  }>(
    sql`select id, name, letzter_erfolg, letzter_fehler from quellen
         where aktiv and coalesce(letzter_erfolg, erstellt_am) < ${grenze.toISOString()}::timestamptz order by name`,
  );
  const aktionen = await db.execute<{ id: string; name: string; anzahl: string }>(sql`
    select q.id, q.name, count(*) as anzahl from postfach_aktionen a join quellen q on q.id = a.quelle_id
     where a.ergebnis = 'fehler' and a.zeit > ${new Date(jetzt.getTime() - 86_400_000).toISOString()}::timestamptz
     group by q.id, q.name order by q.name`);
  return [
    ...[...alt].map(
      (q): Meldung => ({
        anlass: "postfach",
        zustand: `abruf:${q.id}`,
        betreff: `Belegt: Postfach „${q.name}“ nicht abgerufen`,
        zeilen: [
          q.letzter_erfolg
            ? `Das Postfach „${q.name}“ wurde seit ${zeit(q.letzter_erfolg)} nicht erfolgreich abgerufen.`
            : `Das Postfach „${q.name}“ wurde noch nie erfolgreich abgerufen.`,
          ...(q.letzter_fehler ? [`Letzter Fehler: ${q.letzter_fehler.slice(0, 300)}`] : []),
        ],
        pfad: "/quellen",
      }),
    ),
    ...[...aktionen].map(
      (q): Meldung => ({
        anlass: "postfach",
        zustand: `aktion:${q.id}`,
        betreff: `Belegt: Aktion im Postfach „${q.name}“ fehlgeschlagen`,
        zeilen: [`Im Postfach „${q.name}“ sind in den letzten 24 Stunden ${q.anzahl} Aktionen fehlgeschlagen.`],
        pfad: "/quellen",
      }),
    ),
    ...(await firmenpostfaecher(db, tage, jetzt)),
  ];
}

/** Der letzte gespeicherte Lauf der Prüfung (server/pruefung/kette.ts) mit Befunden; neue Befunde sind ein neuer Zustand */
async function kette(db: Database): Promise<Meldung[]> {
  const lauf = await letztePruefung(db);
  if (!lauf || lauf.ok) return [];
  const befunde = lauf.befundListe;
  const arten = [...new Set(befunde.map((b) => `${b.art} in ${b.tabelle}`))].slice(0, 5);
  return [
    {
      anlass: "kette",
      zustand: `befunde:${kurz(JSON.stringify(befunde.map((b) => [b.art, b.tabelle, b.zeile, b.seq])))}`,
      betreff: "Belegt: Prüfung der Kette mit Befund",
      zeilen: [
        `Die Prüfung von Hash-Kette, Kopf und Siegeln am ${zeit(lauf.geprueftAm)} meldet ${lauf.befunde} Befund${lauf.befunde > 1 ? "e" : ""}.`,
        `Betroffen: ${arten.join(", ")}.`,
      ],
      pfad: "/pruefung",
    },
  ];
}

/** Offene Löschanträge an jede Person, die sie als zweite bestätigen darf (Inhaber und Steuerberatung, nie der Antragsteller) */
async function loeschung(db: Database): Promise<Meldung[]> {
  const offen = await db.execute<{ id: string; beantragt_von: string; asn: number }>(sql`
    select l.id, l.beantragt_von, a.nummer as asn from loeschungen l
      join archivnummern a on a.dokument_id = l.dokument_id
     where l.bestaetigt_am is null order by a.nummer`);
  if (!offen.length) return [];
  const personen = await db.execute<{ email: string }>(sql`
    select email from "user" where role in ('inhaber', 'steuerberatung') and entzogen_am is null order by email`);
  return [...personen].flatMap((p): Meldung[] => {
    const fuer = [...offen].filter((o) => o.beantragt_von !== `nutzer:${p.email}`);
    if (!fuer.length) return [];
    const asns = fuer.slice(0, 20).map((o) => Number(o.asn));
    return [
      {
        anlass: "loeschung",
        zustand: `${p.email}:${kurz(fuer.map((o) => o.id).join(","))}`,
        betreff: `Belegt: ${fuer.length} Löschantrag${fuer.length > 1 ? "e warten" : " wartet"} auf dich`,
        zeilen: [
          `${fuer.length} Löschantrag${fuer.length > 1 ? "e warten" : " wartet"} auf die Bestätigung durch eine zweite Person: ${asnListe(asns, fuer.length)}.`,
        ],
        pfad: "/fristen",
        empfaenger: [p.email],
      },
    ];
  });
}

/**
 * Wöchentlich: Fristen, die in den nächsten 30 Tagen enden (mit Verlängerung deren Ende); Zustand ist die Kalenderwoche. Gesetzliche Fristen enden
 * zum Löschen hin, freiwillige (etwa Garantie oder Kündigung) sind eine Erinnerung; die Mail nennt beide getrennt
 */
async function fristen(db: Database, { heute }: Lage): Promise<Meldung[]> {
  const zeilen = await db.execute<{ asn: number; freiwillig: boolean }>(sql`
    select a.nummer as asn, e.art = 'freiwillig' as freiwillig from dokumente d
      join archivnummern a on a.dokument_id = d.id
      join lateral (select x.frist_bis, x.art from einordnungen x where x.dokument_id = d.id
                     order by x.erstellt_am desc, x.id desc limit 1) e on true
     where not ${geloescht} and ${keptUntil} between ${heute}::date and ${heute}::date + 30
     order by a.nummer`);
  const gesamt = zeilen.length;
  if (!gesamt) return [];
  const woche = await db.execute<{ woche: string }>(sql`select to_char(${heute}::date, 'IYYY-IW') as woche`);
  const gesetzlich = zeilen.filter((z) => !z.freiwillig).map((z) => Number(z.asn));
  const freiwillig = zeilen.filter((z) => z.freiwillig).map((z) => Number(z.asn));
  const liste = (asns: number[]) => asnListe(asns.slice(0, 20), asns.length);
  return [
    {
      anlass: "fristen",
      zustand: `woche:${woche[0]!.woche}`,
      betreff: `Belegt: ${gesamt} Frist${gesamt > 1 ? "en enden" : " endet"} in den nächsten 30 Tagen`,
      zeilen: [
        ...(gesetzlich.length
          ? [
              `Gesetzliche Frist: ${gesetzlich.length} Dokument${gesetzlich.length > 1 ? "e" : ""}, ${liste(gesetzlich)}. Danach lassen sie sich löschen; gelöscht wird nur auf Antrag.`,
            ]
          : []),
        ...(freiwillig.length
          ? [
              `Freiwillige Frist, etwa Garantie oder Kündigung: ${freiwillig.length} Dokument${freiwillig.length > 1 ? "e" : ""}, ${liste(freiwillig)}. Jetzt ist die Zeit, noch etwas zu tun.`,
            ]
          : []),
      ],
      pfad: "/fristen",
      abstandStunden: 24 * 7,
    },
  ];
}

async function eingang(db: Database, { anzahl }: Anlaesse["eingang"]): Promise<Meldung[]> {
  const [z] = await db.execute<{ offen: string }>(sql`
    select count(*) as offen from dokumente d
     where not exists (select 1 from einordnungen e where e.dokument_id = d.id) and not ${geloescht}`);
  const offen = Number(z?.offen ?? 0);
  if (offen <= anzahl) return [];
  return [
    {
      anlass: "eingang",
      zustand: `ueber:${anzahl}`,
      betreff: `Belegt: ${offen} Dokumente im Eingang`,
      zeilen: [`Im Eingang warten ${offen} Dokumente auf ihre Einordnung, mehr als ${anzahl}.`],
      pfad: "/eingang",
    },
  ];
}

/**
 * Fehlgeschlagene Workflows der letzten 24 Stunden, höchstens eine Mail am Tag; dazu Weitergaben (Aktion „Original an
 * Adresse senden“), bei denen Belegt aufgegeben hat
 */
async function workflow(db: Database, { jetzt, heute }: Lage): Promise<Meldung[]> {
  const seit = new Date(jetzt.getTime() - 86_400_000).toISOString();
  const zeilen = await db.execute<{ name: string; anzahl: string }>(sql`
    select name, count(*) as anzahl from (
      select workflow_name as name from workflow_laeufe where ergebnis = 'fehler' and zeitpunkt > ${seit}::timestamptz
      union all
      select workflow_name from weitergaben where stand = 'fehlgeschlagen' and letzter_versuch > ${seit}::timestamptz
    ) f group by name order by name`);
  if (!zeilen.length) return [];
  const gesamt = [...zeilen].reduce((s, z) => s + Number(z.anzahl), 0);
  return [
    {
      anlass: "workflow",
      zustand: `tag:${heute}`,
      betreff: `Belegt: ${gesamt} Workflow-${gesamt > 1 ? "Läufe" : "Lauf"} fehlgeschlagen`,
      zeilen: [
        `In den letzten 24 Stunden ${gesamt > 1 ? "sind" : "ist"} ${gesamt} ${gesamt > 1 ? "Läufe" : "Lauf"} fehlgeschlagen:`,
        ...[...zeilen].map((z) => `- „${z.name}“: ${z.anzahl}`),
      ],
      pfad: "/workflows",
    },
  ];
}

/** Alle Meldungen der eingeschalteten Anlässe */
export async function meldungenSammeln(db: Database, anlaesse: Anlaesse, lage: Lage): Promise<Meldung[]> {
  const teile = await Promise.all([
    anlaesse.backup.an ? backup(db, anlaesse.backup, lage) : [],
    anlaesse.postfach.an ? postfach(db, anlaesse.postfach, lage) : [],
    anlaesse.kette.an ? kette(db) : [],
    anlaesse.loeschung.an ? loeschung(db) : [],
    anlaesse.fristen.an ? fristen(db, lage) : [],
    anlaesse.eingang.an ? eingang(db, anlaesse.eingang) : [],
    anlaesse.workflow.an ? workflow(db, lage) : [],
  ]);
  return teile.flat();
}
