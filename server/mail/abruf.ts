import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { FetchResult, MailboxFolder, MailSource } from "../../shared/api/operations.ts";
import { entschluesseln, verschluesseln } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { mailboxSourcesTable } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { freigeben, herzschlag, sperren, TAKT_MS } from "./abruf-sperre.ts";
import { type Adresse, vormerken } from "./aktionen.ts";
import { type AktionenErgebnis, aktionenAusfuehren } from "./aktionen-ausfuehren.ts";
import { mailAufnehmen } from "./import.ts";
import { type Abfragen, jmapHolen } from "./jmap.ts";
import { accessToken, type OAuthKonfig } from "./oauth.ts";
import { abrufFehler } from "./pruefen.ts";

/** Ein geöffnetes Postfach; die Umsetzung mit imapflow steht in imapflow.ts, Tests nehmen eine eigene */
export interface Postfach {
  uidValidity: number;
  /** Nachrichten mit UID größer als seitUid, aufsteigend */
  neue(seitUid: number): AsyncIterable<{ uid: number; roh: Uint8Array }>;
  schliessen(): Promise<void>;
  /** Alle Ordner des Kontos, für die Wahl des Zielordners */
  ordner?(): Promise<Ordner[]>;
  /** Nur mit schreiben geöffnet: Aktionen nach dem Abholen (server/mail/aktionen-ausfuehren.ts), je Mail über die UID */
  bearbeiten?: Bearbeiten;
}

/**
 * Ein Ordner des Kontos: id ist bei IMAP der volle Pfad, bei JMAP die Mailbox-ID; pfad zum Anzeigen; papierkorb, wenn
 * Verschieben dorthin wie Löschen gilt (papierkorb.ts)
 */
export type Ordner = MailboxFolder;

/** Aktionen an einer Mail im geöffneten Ordner; jede wirft, wenn der Server sie ablehnt */
export interface Bearbeiten {
  gibtEs(uid: number): Promise<boolean>;
  /** Rohdaten der Mail, null, wenn es die UID im Ordner nicht mehr gibt */
  roh(uid: number): Promise<Uint8Array | null>;
  flagge(uid: number, flagge: "\\Seen" | "\\Flagged"): Promise<void>;
  verschieben(uid: number, ziel: string): Promise<void>;
  loeschen(uid: number): Promise<void>;
}

export interface Zugang {
  host: string;
  port: number;
  tls: boolean;
  benutzer: string;
  passwort: string;
  ordner: string;
  /** IMAP mit OAuth (XOAUTH2) statt Passwort */
  accessToken?: string;
  /** Neues Refresh-Token, das zugangZu gespeichert hat; nur, damit es nie in einer Fehlermeldung landet */
  refreshToken?: string;
  /** Ordner zum Schreiben öffnen (Aktionen nach dem Abholen); sonst nur lesend */
  schreiben?: boolean;
}

/** Was ein Abruf neben dem Postfach braucht: HTTP für JMAP und OAuth (Tests geben eigenes), die OAuth-Apps */
export interface AbrufOptionen {
  abfragen?: Abfragen;
  oauth?: OAuthKonfig;
}

export type Oeffnen = (zugang: Zugang) => Promise<Postfach>;

export const QuelleEingabe = z.object({
  name: z.string().trim().min(1).max(200),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(993),
  tls: z.boolean().default(true),
  benutzer: z.string().trim().min(1).max(320),
  passwort: z.string().min(1).max(1000),
  ordner: z.string().trim().min(1).max(200).default("INBOX"),
  /** imap, oder jmap (Sitzung unter https://host:port/.well-known/jmap) */
  art: z.enum(["imap", "jmap"]).default("imap"),
});

/** Quelle ohne Chiffrat, für Antworten an die Oberfläche */
export type QuelleOhneGeheimnis = MailSource;
export const ohneGeheimnis = ({ ciphertext: _, ...q }: typeof mailboxSourcesTable.$inferSelect): QuelleOhneGeheimnis =>
  q;

export async function anlegen(
  db: Database,
  schluessel: Buffer,
  eingabe: z.infer<typeof QuelleEingabe>,
  akteur: string,
) {
  const { passwort, ...rest } = eingabe;
  const [neu] = await withActor(db, akteur, (tx) =>
    tx
      .insert(mailboxSourcesTable)
      .values({ ...rest, ciphertext: verschluesseln(schluessel, Buffer.from(passwort)) })
      .returning(),
  );
  return ohneGeheimnis(neu!);
}

/** Postfach mit OAuth: das Refresh-Token liegt verschlüsselt an der Stelle des Passworts */
export async function oauthAnlegen(
  db: Database,
  schluessel: Buffer,
  e: {
    name: string;
    ordner: string;
    host: string;
    benutzer: string;
    refreshToken: string;
    oauth: "microsoft" | "google";
  },
  akteur: string,
) {
  const [neu] = await withActor(db, akteur, (tx) =>
    tx
      .insert(mailboxSourcesTable)
      .values({
        name: e.name,
        host: e.host,
        port: 993,
        tls: true,
        benutzer: e.benutzer,
        ordner: e.ordner,
        art: "imap",
        oauth: e.oauth,
        ciphertext: verschluesseln(schluessel, Buffer.from(e.refreshToken)),
      })
      .returning(),
  );
  return ohneGeheimnis(neu!);
}

export async function listen(db: Database): Promise<QuelleOhneGeheimnis[]> {
  return (await db.select().from(mailboxSourcesTable).orderBy(mailboxSourcesTable.erstelltAm)).map(ohneGeheimnis);
}

/** Entfernt ein Postfach; "protokoll", wenn Aktionen im Postfach vorgemerkt oder protokolliert sind (append-only) */
export async function entfernen(
  db: Database,
  id: string,
  akteur: string,
): Promise<"entfernt" | "unbekannt" | "protokoll"> {
  try {
    const [q] = await withActor(db, akteur, (tx) =>
      tx.delete(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, id)).returning({ id: mailboxSourcesTable.id }),
    );
    return q ? "entfernt" : "unbekannt";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23503") return "protokoll";
    throw err;
  }
}

export async function aktivSetzen(db: Database, id: string, aktiv: boolean, akteur: string) {
  const [q] = await withActor(db, akteur, (tx) =>
    tx.update(mailboxSourcesTable).set({ aktiv }).where(eq(mailboxSourcesTable.id, id)).returning(),
  );
  return q ? ohneGeheimnis(q) : null;
}

export type AbrufErgebnis = FetchResult;

type QuelleZeile = typeof mailboxSourcesTable.$inferSelect;

/**
 * Zugang zu einer Quelle mit entschlüsseltem Passwort; bei OAuth mit frischem Access-Token. Microsoft gibt dabei ein
 * neues Refresh-Token, das alte verfällt irgendwann; es wird gleich wieder verschlüsselt gespeichert.
 */
export async function zugangZu(
  db: Database,
  schluessel: Buffer,
  q: QuelleZeile,
  akteur: string,
  { abfragen, oauth }: AbrufOptionen = {},
): Promise<Zugang> {
  const geheimnis = entschluesseln(schluessel, q.ciphertext).toString();
  const zugang = { host: q.host, port: q.port, tls: q.tls, benutzer: q.benutzer, ordner: q.ordner };
  if (!q.oauth) return { ...zugang, passwort: geheimnis };
  const app = oauth?.[q.oauth];
  if (!app) throw new Error(`OAuth für ${q.oauth} ist auf dem Server nicht eingerichtet`);
  const t = await accessToken(q.oauth, app, geheimnis, abfragen);
  if (t.refreshToken)
    await withActor(db, akteur, (tx) =>
      tx
        .update(mailboxSourcesTable)
        .set({ ciphertext: verschluesseln(schluessel, Buffer.from(t.refreshToken!)) })
        .where(eq(mailboxSourcesTable.id, q.id)),
    );
  return { ...zugang, passwort: "", accessToken: t.accessToken, refreshToken: t.refreshToken ?? undefined };
}

/** Akteur im Audit-Log für Abruf und Aktionen einer Quelle */
export const quellenAkteur = (q: Pick<QuelleZeile, "art" | "name">) => `system:${q.art}:${q.name}`;

/**
 * Holt neue Mails einer Quelle, höchstens einen Abruf je Quelle über alle Prozesse (abruf-sperre.ts): Läuft schon einer,
 * tut dieser Aufruf nichts und meldet laeuft. Die Sperre wird auch nach einem Fehler freigegeben.
 */
export async function abrufen(
  umgebung: Umgebung,
  schluessel: Buffer,
  quelleId: string,
  oeffnen: Oeffnen,
  optionen: AbrufOptionen = {},
): Promise<AbrufErgebnis> {
  const { db } = umgebung;
  const stand = await sperren(db, quelleId);
  if (stand.art === "unbekannt") throw new Error("Quelle nicht gefunden");
  if (stand.art === "laeuft") return { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null, laeuft: true };
  const { inhaber } = stand;
  // Auch ein Lauf, der nur wartet (Öffnen, Token, leere JMAP-Seite), hält die Sperre
  const takt = setInterval(() => void herzschlag(db, quelleId, inhaber).catch(() => {}), TAKT_MS);
  takt.unref();
  try {
    return await abrufDurchfuehren(umgebung, schluessel, quelleId, oeffnen, optionen, inhaber);
  } finally {
    clearInterval(takt);
    // Scheitert das Freigeben, räumt die Frist der Sperre auf; das Ergebnis des Abrufs bleibt
    await freigeben(db, quelleId, inhaber).catch(() => {
      console.error(`Abruf der Quelle ${quelleId}: Die Sperre ließ sich nicht freigeben, die Frist räumt sie auf`);
    });
  }
}

/**
 * Holt neue Mails einer Quelle: jede für sich aufgenommen, letzte_uid nach jeder Mail fortgeschrieben, damit ein Abbruch
 * nichts doppelt holt und nichts auslässt. Ein Fehler steht in letzter_fehler; das Passwort steht nirgends im Klartext.
 * Ist eine Aktion eingestellt, kommt jede Mail erst nach ihrer Aufnahme in die Warteschlange (vormerken).
 */
async function abrufDurchfuehren(
  umgebung: Umgebung,
  schluessel: Buffer,
  quelleId: string,
  oeffnen: Oeffnen,
  optionen: AbrufOptionen,
  inhaber: string,
): Promise<AbrufErgebnis> {
  const { db } = umgebung;
  const [q] = await db.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, quelleId));
  if (!q) throw new Error("Quelle nicht gefunden");
  const akteur = quellenAkteur(q);
  const ergebnis: AbrufErgebnis = { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null };
  // Stand nur fortschreiben, solange das Postfach noch dort liegt, wo der Abruf begann (sonst hat ein Ändern ihn zurückgesetzt)
  // und dieser Lauf die Sperre hält (sonst schreibt ein verdrängter Lauf über den Stand des anderen)
  const unveraendert = and(
    sql`exists (select 1 from abruf_sperren where quelle_id = ${q.id} and inhaber = ${inhaber})`,
    eq(mailboxSourcesTable.id, q.id),
    eq(mailboxSourcesTable.host, q.host),
    eq(mailboxSourcesTable.port, q.port),
    eq(mailboxSourcesTable.benutzer, q.benutzer),
    eq(mailboxSourcesTable.ordner, q.ordner),
  );
  // Erst nach der Aufnahme (Transaktion festgeschrieben) vorgemerkt; scheitert die Aufnahme, gibt es keine Aktion
  const aufnehmen = async (roh: Uint8Array, adresse: Adresse) => {
    // Hat ein anderer Abruf die Sperre übernommen, nimmt dieser nichts mehr auf
    // Ein Datenbankfehler hier trägt die Anweisung samt Parametern: nur ein fester Satz geht ins Ergebnis und ins Audit-Log
    const gehalten = await herzschlag(db, q.id, inhaber).catch(() => {
      throw new Error("Die Sperre des Abrufs ließ sich nicht prüfen");
    });
    if (!gehalten) throw new Error("Ein anderer Abruf hat das Postfach übernommen");
    const { id, neu, anhaengeVorhanden } = await mailAufnehmen(umgebung, roh, "mail", akteur);
    ergebnis.anhaengeVorhanden += anhaengeVorhanden;
    if (neu) ergebnis.neu++;
    else ergebnis.doppelt++;
    if (q.aktion === "keine") return;
    // Nach einem Wechsel der Adresse gelten UID und Benutzer nicht mehr: nichts vormerken, was dem alten Postfach gehörte.
    // Die Zeile bleibt bis zum Ende gesperrt (for share), ein gleichzeitiges Ändern (for update) wartet darauf.
    await withActor(db, akteur, async (tx) => {
      const [dort] = await tx
        .select({ id: mailboxSourcesTable.id })
        .from(mailboxSourcesTable)
        .where(unveraendert)
        .for("share");
      if (dort) await vormerken(tx, { quelleId: q.id, dokumentId: id, roh, ...adresse });
    });
  };
  let postfach: Postfach | null = null;
  let geheimnisse: string[] = [];
  try {
    // Das gespeicherte Geheimnis (Passwort oder Refresh-Token) gilt auch, wenn schon zugangZu scheitert
    geheimnisse = [entschluesseln(schluessel, q.ciphertext).toString()];
    const zugang = await zugangZu(db, schluessel, q, akteur, optionen);
    geheimnisse.push(zugang.passwort, zugang.accessToken ?? "", zugang.refreshToken ?? "");
    if (q.art === "jmap") {
      const stand = await jmapHolen(
        zugang,
        q.jmapStand,
        (roh, jmapId) => aufnehmen(roh, { ordner: q.ordner, jmapId }),
        optionen.abfragen,
      );
      await withActor(db, akteur, (tx) => tx.update(mailboxSourcesTable).set({ jmapStand: stand }).where(unveraendert));
      return ergebnis;
    }
    postfach = await oeffnen(zugang);
    const uidValidity = postfach.uidValidity;
    let seit = q.uidValidity === uidValidity ? q.letzteUid : 0;
    if (seit !== q.letzteUid || q.uidValidity !== uidValidity) {
      await withActor(db, akteur, (tx) =>
        tx.update(mailboxSourcesTable).set({ letzteUid: 0, uidValidity }).where(unveraendert),
      );
    }
    for await (const nachricht of postfach.neue(seit)) {
      await aufnehmen(nachricht.roh, { ordner: q.ordner, uidValidity, uid: nachricht.uid });
      seit = Math.max(seit, nachricht.uid);
      await withActor(db, akteur, (tx) => tx.update(mailboxSourcesTable).set({ letzteUid: seit }).where(unveraendert));
    }
  } catch (err) {
    // Nie das Objekt, nie die Rohantwort des Servers: bei erkanntem Grund ein fester Satz
    ergebnis.fehler = abrufFehler(err, geheimnisse);
  } finally {
    await postfach?.schliessen().catch(() => {});
    await withActor(db, akteur, (tx) =>
      tx
        .update(mailboxSourcesTable)
        .set({
          letzterAbruf: new Date(),
          letzterFehler: ergebnis.fehler,
          ...(ergebnis.fehler ? {} : { letzterErfolg: new Date() }),
        })
        .where(unveraendert),
    );
  }
  return ergebnis;
}

/** Ruft alle aktiven Quellen nacheinander ab; danach die fälligen Aktionen im Postfach */
export async function alleAbrufen(
  umgebung: Umgebung,
  schluessel: Buffer,
  oeffnen: Oeffnen,
  optionen: AbrufOptionen = {},
) {
  const aktive = (await listen(umgebung.db)).filter((q) => q.aktiv);
  const ergebnisse: Record<string, AbrufErgebnis & { aktionen: AktionenErgebnis }> = {};
  for (const q of aktive) {
    const abruf = await abrufen(umgebung, schluessel, q.id, oeffnen, optionen);
    const aktionen = await aktionenAusfuehren(umgebung, schluessel, q.id, oeffnen, optionen);
    ergebnisse[q.name] = { ...abruf, aktionen };
  }
  return ergebnisse;
}
