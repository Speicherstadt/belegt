import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Occasions } from "../../shared/api/notifications.ts";
import type { Datenbank } from "../db/client.ts";
import { keptUntil } from "../einordnung/retention-extension.ts";
import { backupState } from "../operations/backup.ts";
import { letztePruefung } from "../pruefung/kette.ts";
import type { NotificationOccasion } from "./settings.ts";

/*
 * Was gemeldet wird, je Anlass (docs/betrieb.md#benachrichtigungen). Datensparsam: Zahlen, Namen von Postfächern und
 * Workflows, die der Inhaber selbst vergeben hat, Archivnummern; nie Titel, Dateinamen, Absender oder Text von Dokumenten.
 * Jede Meldung trägt einen Zustand: Dieselbe Meldung im selben Zustand geht höchstens einmal je Abstand hinaus
 * (notify.ts), ein neuer Zustand sofort.
 */

export interface Notification {
  occasion: NotificationOccasion;
  state: string;
  subject: string;
  lines: string[];
  /** Seite von Belegt, auf die der Link zeigt */
  path: string;
  /** Nur diese Empfänger statt der eingestellten (Löschanträge an die, die bestätigen dürfen) */
  recipients?: string[];
  /** Abstand für dieselbe Meldung im selben Zustand, Vorgabe ein Tag */
  intervalHours?: number;
}

export interface NotificationTime {
  now: Date;
  /** Heutiger Tag in Deutschland, JJJJ-MM-TT */
  today: string;
}

const formatTime = (date: Date | string) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(
    new Date(date),
  );
const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const formatAsnList = (asns: number[], total: number) =>
  `ASN ${asns.join(", ")}${total > asns.length ? ` und ${total - asns.length} weitere` : ""}`;

const deleted = sql`exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)`;

async function checkBackup(
  db: Datenbank,
  { tage: days }: Occasions["backup"],
  { now }: NotificationTime,
): Promise<Notification[]> {
  const state = await backupState(db, now);
  const notifications: Notification[] = state.fehlgeschlagen.map(({ art: kind, lauf: run }) => ({
    occasion: "backup",
    state: `fehler:${kind}:${run.am}`,
    subject: kind === "backup" ? "Belegt: Sicherung fehlgeschlagen" : "Belegt: Test-Restore fehlgeschlagen",
    lines: [
      `${kind === "backup" ? "Die Sicherung" : "Der Test-Restore"} am ${formatTime(run.am)} ist fehlgeschlagen.`,
      ...(run.meldung ? [`Meldung: ${run.meldung.slice(0, 300)}`] : []),
    ],
    path: "/",
  }));
  // Ohne jeden Lauf ist keine Sicherung eingerichtet; das sagt die Startseite, nicht täglich eine Mail
  const lastBackupAt = state.letztesBackup?.am;
  const stale = lastBackupAt
    ? now.getTime() - new Date(lastBackupAt).getTime() > days * 86_400_000
    : state.zustand !== "keins";
  if (state.zustand !== "keins" && stale)
    notifications.push({
      occasion: "backup",
      state: `veraltet:${lastBackupAt ?? "nie"}`,
      subject: "Belegt: keine aktuelle Sicherung",
      lines: [
        lastBackupAt
          ? `Das letzte erfolgreiche Backup war am ${formatTime(lastBackupAt)}, vor mehr als ${days} Tagen.`
          : "Es gibt noch kein erfolgreiches Backup.",
      ],
      path: "/",
    });
  return notifications;
}

async function checkMailboxes(
  db: Datenbank,
  { tage: days }: Occasions["postfach"],
  { now }: NotificationTime,
): Promise<Notification[]> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const staleMailboxes = await db.execute<{
    id: string;
    name: string;
    letzter_erfolg: Date | null;
    letzter_fehler: string | null;
  }>(
    sql`select id, name, letzter_erfolg, letzter_fehler from quellen
         where aktiv and coalesce(letzter_erfolg, erstellt_am) < ${cutoff.toISOString()}::timestamptz order by name`,
  );
  const failedActions = await db.execute<{ id: string; name: string; anzahl: string }>(sql`
    select q.id, q.name, count(*) as anzahl from postfach_aktionen a join quellen q on q.id = a.quelle_id
     where a.ergebnis = 'fehler' and a.zeit > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz
     group by q.id, q.name order by q.name`);
  return [
    ...[...staleMailboxes].map(
      (q): Notification => ({
        occasion: "postfach",
        state: `abruf:${q.id}`,
        subject: `Belegt: Postfach „${q.name}“ nicht abgerufen`,
        lines: [
          q.letzter_erfolg
            ? `Das Postfach „${q.name}“ wurde seit ${formatTime(q.letzter_erfolg)} nicht erfolgreich abgerufen.`
            : `Das Postfach „${q.name}“ wurde noch nie erfolgreich abgerufen.`,
          ...(q.letzter_fehler ? [`Letzter Fehler: ${q.letzter_fehler.slice(0, 300)}`] : []),
        ],
        path: "/quellen",
      }),
    ),
    ...[...failedActions].map(
      (q): Notification => ({
        occasion: "postfach",
        state: `aktion:${q.id}`,
        subject: `Belegt: Aktion im Postfach „${q.name}“ fehlgeschlagen`,
        lines: [`Im Postfach „${q.name}“ sind in den letzten 24 Stunden ${q.anzahl} Aktionen fehlgeschlagen.`],
        path: "/quellen",
      }),
    ),
  ];
}

/** Der letzte gespeicherte Lauf der Prüfung (server/pruefung/kette.ts) mit Befunden; neue Befunde sind ein neuer Zustand */
async function checkHashChain(db: Datenbank): Promise<Notification[]> {
  const run = await letztePruefung(db);
  if (!run || run.ok) return [];
  const findings = run.befundListe;
  const kinds = [...new Set(findings.map((b) => `${b.art} in ${b.tabelle}`))].slice(0, 5);
  return [
    {
      occasion: "kette",
      state: `befunde:${shortHash(JSON.stringify(findings.map((b) => [b.art, b.tabelle, b.zeile, b.seq])))}`,
      subject: "Belegt: Prüfung der Kette mit Befund",
      lines: [
        `Die Prüfung von Hash-Kette, Kopf und Siegeln am ${formatTime(run.geprueftAm)} meldet ${run.befunde} Befund${run.befunde > 1 ? "e" : ""}.`,
        `Betroffen: ${kinds.join(", ")}.`,
      ],
      path: "/pruefung",
    },
  ];
}

/** Offene Löschanträge an jede Person, die sie als zweite bestätigen darf (Inhaber und Steuerberatung, nie der Antragsteller) */
async function checkDeletionRequests(db: Datenbank): Promise<Notification[]> {
  const open = await db.execute<{ id: string; beantragt_von: string; asn: number }>(sql`
    select l.id, l.beantragt_von, a.nummer as asn from loeschungen l
      join archivnummern a on a.dokument_id = l.dokument_id
     where l.bestaetigt_am is null order by a.nummer`);
  if (!open.length) return [];
  const people = await db.execute<{ email: string }>(sql`
    select email from "user" where role in ('inhaber', 'steuerberatung') and entzogen_am is null order by email`);
  return [...people].flatMap((p): Notification[] => {
    const requests = [...open].filter((o) => o.beantragt_von !== `nutzer:${p.email}`);
    if (!requests.length) return [];
    const asns = requests.slice(0, 20).map((o) => Number(o.asn));
    return [
      {
        occasion: "loeschung",
        state: `${p.email}:${shortHash(requests.map((o) => o.id).join(","))}`,
        subject: `Belegt: ${requests.length} Löschantrag${requests.length > 1 ? "e warten" : " wartet"} auf dich`,
        lines: [
          `${requests.length} Löschantrag${requests.length > 1 ? "e warten" : " wartet"} auf die Bestätigung durch eine zweite Person: ${formatAsnList(asns, requests.length)}.`,
        ],
        path: "/fristen",
        recipients: [p.email],
      },
    ];
  });
}

/**
 * Wöchentlich: Fristen, die in den nächsten 30 Tagen enden (mit Verlängerung deren Ende); Zustand ist die Kalenderwoche. Gesetzliche Fristen enden
 * zum Löschen hin, freiwillige (etwa Garantie oder Kündigung) sind eine Erinnerung; die Mail nennt beide getrennt
 */
async function checkRetentionPeriods(db: Datenbank, { today }: NotificationTime): Promise<Notification[]> {
  const rows = await db.execute<{ asn: number; freiwillig: boolean }>(sql`
    select a.nummer as asn, e.art = 'freiwillig' as freiwillig from dokumente d
      join archivnummern a on a.dokument_id = d.id
      join lateral (select x.frist_bis, x.art from einordnungen x where x.dokument_id = d.id
                     order by x.erstellt_am desc, x.id desc limit 1) e on true
     where not ${deleted} and ${keptUntil} between ${today}::date and ${today}::date + 30
     order by a.nummer`);
  const total = rows.length;
  if (!total) return [];
  const week = await db.execute<{ woche: string }>(sql`select to_char(${today}::date, 'IYYY-IW') as woche`);
  const statutory = rows.filter((z) => !z.freiwillig).map((z) => Number(z.asn));
  const voluntary = rows.filter((z) => z.freiwillig).map((z) => Number(z.asn));
  const summarizeAsns = (asns: number[]) => formatAsnList(asns.slice(0, 20), asns.length);
  return [
    {
      occasion: "fristen",
      state: `woche:${week[0]!.woche}`,
      subject: `Belegt: ${total} Frist${total > 1 ? "en enden" : " endet"} in den nächsten 30 Tagen`,
      lines: [
        ...(statutory.length
          ? [
              `Gesetzliche Frist: ${statutory.length} Dokument${statutory.length > 1 ? "e" : ""}, ${summarizeAsns(statutory)}. Danach lassen sie sich löschen; gelöscht wird nur auf Antrag.`,
            ]
          : []),
        ...(voluntary.length
          ? [
              `Freiwillige Frist, etwa Garantie oder Kündigung: ${voluntary.length} Dokument${voluntary.length > 1 ? "e" : ""}, ${summarizeAsns(voluntary)}. Jetzt ist die Zeit, noch etwas zu tun.`,
            ]
          : []),
      ],
      path: "/fristen",
      intervalHours: 24 * 7,
    },
  ];
}

async function checkInbox(db: Datenbank, { anzahl: threshold }: Occasions["eingang"]): Promise<Notification[]> {
  const [z] = await db.execute<{ offen: string }>(sql`
    select count(*) as offen from dokumente d
     where not exists (select 1 from einordnungen e where e.dokument_id = d.id) and not ${deleted}`);
  const open = Number(z?.offen ?? 0);
  if (open <= threshold) return [];
  return [
    {
      occasion: "eingang",
      state: `ueber:${threshold}`,
      subject: `Belegt: ${open} Dokumente im Eingang`,
      lines: [`Im Eingang warten ${open} Dokumente auf ihre Einordnung, mehr als ${threshold}.`],
      path: "/eingang",
    },
  ];
}

/**
 * Fehlgeschlagene Workflows der letzten 24 Stunden, höchstens eine Mail am Tag; dazu Weitergaben (Aktion „Original an
 * Adresse senden“), bei denen Belegt aufgegeben hat
 */
async function checkWorkflows(db: Datenbank, { now, today }: NotificationTime): Promise<Notification[]> {
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const rows = await db.execute<{ name: string; anzahl: string }>(sql`
    select name, count(*) as anzahl from (
      select workflow_name as name from workflow_laeufe where ergebnis = 'fehler' and zeitpunkt > ${since}::timestamptz
      union all
      select workflow_name from weitergaben where stand = 'fehlgeschlagen' and letzter_versuch > ${since}::timestamptz
    ) f group by name order by name`);
  if (!rows.length) return [];
  const total = [...rows].reduce((s, z) => s + Number(z.anzahl), 0);
  return [
    {
      occasion: "workflow",
      state: `tag:${today}`,
      subject: `Belegt: ${total} Workflow-${total > 1 ? "Läufe" : "Lauf"} fehlgeschlagen`,
      lines: [
        `In den letzten 24 Stunden ${total > 1 ? "sind" : "ist"} ${total} ${total > 1 ? "Läufe" : "Lauf"} fehlgeschlagen:`,
        ...[...rows].map((z) => `- „${z.name}“: ${z.anzahl}`),
      ],
      path: "/workflows",
    },
  ];
}

/** Alle Meldungen der eingeschalteten Anlässe */
export async function collectNotifications(
  db: Datenbank,
  occasions: Occasions,
  time: NotificationTime,
): Promise<Notification[]> {
  const batches = await Promise.all([
    occasions.backup.an ? checkBackup(db, occasions.backup, time) : [],
    occasions.postfach.an ? checkMailboxes(db, occasions.postfach, time) : [],
    occasions.kette.an ? checkHashChain(db) : [],
    occasions.loeschung.an ? checkDeletionRequests(db) : [],
    occasions.fristen.an ? checkRetentionPeriods(db, time) : [],
    occasions.eingang.an ? checkInbox(db, occasions.eingang) : [],
    occasions.workflow.an ? checkWorkflows(db, time) : [],
  ]);
  return batches.flat();
}
