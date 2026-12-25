import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isReturnFolder } from "../../shared/api/documents.ts";
import type { FetchResult, MailboxFolder, MailSource } from "../../shared/api/operations.ts";
import { canWriteToMailbox } from "../../shared/mailbox-kinds.ts";
import { decrypt, encrypt } from "../crypto.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { quellen } from "../db/schema.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { freigeben, herzschlag, sperren, TAKT_MS } from "./abruf-sperre.ts";
import { type MailboxMessageAddress, queueMailboxAction } from "./actions.ts";
import { fetchAllFolders } from "./all-folders.ts";
import { assertCompanyMailbox, loadCompanyApp } from "./company-access.ts";
import { CompanyAccessError, NO_COMPANY_ACCESS } from "./company-access-error.ts";
import { microsoftMailToken } from "./company-providers.ts";
import { fetchFolder } from "./fetch-folder.ts";
import { fetchGmailSource, GMAIL_READ_ONLY } from "./gmail-source.ts";
import { mailAufnehmen } from "./import.ts";
import type { Abfragen } from "./jmap.ts";
import { fetchJmapSource } from "./jmap-source.ts";
import type { MailFolder } from "./mail-folders.ts";
import { assertActive, MailboxInactiveError } from "./mailbox-active.ts";
import type { ImapStore } from "./mailbox-store.ts";
import { missingMails } from "./missing-mails.ts";
import { accessToken, type OAuthKonfig } from "./oauth.ts";
import { abrufFehler } from "./pruefen.ts";
import { returnedMail } from "./returned-mails.ts";
import { type Bearbeiten, type MailboxActionResult, runMailboxActions } from "./run-actions.ts";

/** Ein geöffnetes Postfach; die Umsetzung steht in imapflow.ts, Tests nehmen eine eigene */
export interface Postfach {
  uidValidity: number;
  /** Nachrichten mit UID größer als seitUid; ankuendigen nennt vorher alle UIDs, auch die, die dann nicht kommen */
  neue(seitUid: number, ankuendigen?: (uids: number[]) => void): AsyncIterable<{ uid: number; roh: Uint8Array }>;
  /** Eine einzelne Mail; null: Der Server gibt sie nicht heraus */
  einzeln(uid: number): Promise<Uint8Array | null | "weg">;
  vorhandene(bisUid: number): Promise<number[]>;
  schliessen(): Promise<void>;
  /** IMAP: Präfix, unter dem der Server persönliche Ordner führt (RFC 2342), etwa „INBOX.“ */
  praefix?: string;
  /** Alle Ordner des Kontos, für die Wahl des Zielordners */
  ordner?(): Promise<Ordner[]>;
  /** Für Quellen mit allen Ordnern: die Ordner mit Mails, und einen davon statt des bisherigen öffnen, nur lesend */
  alleOrdner?: { auflisten(): Promise<MailFolder[]>; oeffnen(pfad: string): Promise<{ uidValidity: number }> };
  /** Nur mit schreiben geöffnet: Aktionen nach dem Abholen (server/mail/run-actions.ts), je Mail über die UID */
  bearbeiten?: Bearbeiten;
  /** Nur mit schreiben geöffnet: eine archivierte Mail ablegen (server/mail/return-mail.ts) */
  ablage?: ImapStore;
}

export type { Bearbeiten };

/**
 * Ein Ordner des Kontos: id ist bei IMAP der volle Pfad, bei JMAP die Mailbox-ID; pfad zum Anzeigen; papierkorb, wenn
 * Verschieben dorthin wie Löschen gilt (trash-folders.ts)
 */
export type Ordner = MailboxFolder;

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
  /** Pause, wenn Google die Anfragen begrenzt (gmail.ts); für Tests */
  warten?: (ms: number) => Promise<unknown>;
  /** Wie lange ein Abruf je Postfach bei Google und JMAP am Stück läuft (mail-queue.ts); für Tests */
  abschnittMs?: number;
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
export const ohneGeheimnis = ({ ciphertext: _, mailAngekommen: __, ...q }: QuelleZeile): QuelleOhneGeheimnis => ({
  ...q,
  ablage: canWriteToMailbox(q),
});

export async function anlegen(
  db: Datenbank,
  schluessel: Buffer,
  eingabe: z.infer<typeof QuelleEingabe>,
  akteur: string,
) {
  const { passwort, ...rest } = eingabe;
  const [neu] = await mitAkteur(db, akteur, (tx) =>
    tx
      .insert(quellen)
      .values({ ...rest, ciphertext: encrypt(schluessel, Buffer.from(passwort)) })
      .returning(),
  );
  return ohneGeheimnis(neu!);
}

/** Postfach mit OAuth: das Refresh-Token liegt verschlüsselt an der Stelle des Passworts */
export async function oauthAnlegen(
  db: Datenbank,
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
  const [neu] = await mitAkteur(db, akteur, (tx) =>
    tx
      .insert(quellen)
      .values({
        name: e.name,
        host: e.host,
        port: 993,
        tls: true,
        benutzer: e.benutzer,
        ordner: e.ordner,
        art: "imap",
        oauth: e.oauth,
        ciphertext: encrypt(schluessel, Buffer.from(e.refreshToken)),
      })
      .returning(),
  );
  return ohneGeheimnis(neu!);
}

export async function listen(db: Datenbank): Promise<QuelleOhneGeheimnis[]> {
  const missing = await missingMails(db);
  const zeilen = await db.select().from(quellen).orderBy(quellen.erstelltAm);
  return zeilen.map((q) => ({ ...ohneGeheimnis(q), refusedMails: missing.get(q.id) ?? 0 }));
}

/** Entfernt ein Postfach; "protokoll", wenn Aktionen im Postfach vorgemerkt oder protokolliert sind (append-only) */
export async function entfernen(
  db: Datenbank,
  id: string,
  akteur: string,
): Promise<"entfernt" | "unbekannt" | "protokoll"> {
  try {
    const [q] = await mitAkteur(db, akteur, (tx) =>
      tx.delete(quellen).where(eq(quellen.id, id)).returning({ id: quellen.id }),
    );
    return q ? "entfernt" : "unbekannt";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23503") return "protokoll";
    throw err;
  }
}

/** „ohne-zugang“: Das Postfach gehörte zu einem entfernten Firmenzugang und lässt sich nicht mehr einschalten */
export async function aktivSetzen(
  db: Datenbank,
  id: string,
  aktiv: boolean,
  akteur: string,
): Promise<QuelleOhneGeheimnis | "ohne-zugang" | null> {
  return mitAkteur(db, akteur, async (tx) => {
    const [alt] = await tx.select().from(quellen).where(eq(quellen.id, id)).for("update");
    if (!alt) return null;
    if (aktiv && !alt.ciphertext && !alt.firmenpostfachId) return "ohne-zugang";
    const [q] = await tx.update(quellen).set({ aktiv }).where(eq(quellen.id, id)).returning();
    return ohneGeheimnis(q!);
  });
}

export type AbrufErgebnis = FetchResult;

type QuelleZeile = typeof quellen.$inferSelect;

/** Das gespeicherte Geheimnis hinter einer Quelle: Passwort, Refresh-Token oder das der App eines Firmenzugangs */
async function geheimnisZu(db: Datenbank, schluessel: Buffer, q: QuelleZeile): Promise<string> {
  if (q.firmenpostfachId) return (await loadCompanyApp(db, schluessel, q.firmenpostfachId)).app.clientSecret;
  // Deaktiviertes Postfach einer Firma, deren Zugang entfernt ist
  if (!q.ciphertext) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  return decrypt(schluessel, q.ciphertext).toString();
}

/**
 * Zugang zu einer Quelle mit entschlüsseltem Passwort; bei OAuth mit frischem Access-Token. Microsoft gibt dabei ein
 * neues Refresh-Token, das alte verfällt irgendwann; es wird gleich wieder verschlüsselt gespeichert.
 */
export async function zugangZu(
  db: Datenbank,
  schluessel: Buffer,
  q: QuelleZeile,
  akteur: string,
  { abfragen, oauth }: AbrufOptionen = {},
): Promise<Zugang> {
  const zugang = { host: q.host, port: q.port, tls: q.tls, benutzer: q.benutzer, ordner: q.ordner };
  if (!canWriteToMailbox(q)) throw new CompanyAccessError(GMAIL_READ_ONLY);
  if (q.firmenpostfachId) {
    const token = await microsoftMailToken((await loadCompanyApp(db, schluessel, q.firmenpostfachId)).app, abfragen);
    return { ...zugang, passwort: "", accessToken: token };
  }
  const geheimnis = await geheimnisZu(db, schluessel, q);
  if (!q.oauth) return { ...zugang, passwort: geheimnis };
  const app = oauth?.[q.oauth];
  if (!app) throw new Error(`OAuth für ${q.oauth} ist auf dem Server nicht eingerichtet`);
  const t = await accessToken(q.oauth, app, geheimnis, abfragen);
  if (t.refreshToken)
    await mitAkteur(db, akteur, (tx) =>
      tx
        .update(quellen)
        .set({ ciphertext: encrypt(schluessel, Buffer.from(t.refreshToken!)) })
        .where(eq(quellen.id, q.id)),
    );
  return { ...zugang, passwort: "", accessToken: t.accessToken, refreshToken: t.refreshToken ?? undefined };
}

/** Akteur im Audit-Log für Abruf und Aktionen einer Quelle */
export const quellenAkteur = (q: Pick<QuelleZeile, "art" | "name">) => `system:${q.art}:${q.name}`;

/**
 * Holt neue Mails einer Quelle, höchstens einen Abruf je Quelle über alle Prozesse (abruf-sperre.ts): Läuft schon einer,
 * tut dieser Aufruf nichts und meldet laeuft. Ein deaktiviertes Postfach ruft er nicht ab (MailboxInactiveError). Die Sperre wird auch nach einem Fehler freigegeben.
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
    const ergebnis = await abrufDurchfuehren(umgebung, schluessel, quelleId, oeffnen, optionen, inhaber);
    const refused = (await missingMails(db)).get(quelleId);
    return refused ? { ...ergebnis, refused } : ergebnis;
  } finally {
    clearInterval(takt);
    // Scheitert das Freigeben, räumt die Frist der Sperre auf; das Ergebnis des Abrufs bleibt
    await freigeben(db, quelleId, inhaber).catch(() => {
      console.error(`Abruf der Quelle ${quelleId}: Die Sperre ließ sich nicht freigeben, die Frist räumt sie auf`);
    });
  }
}

/**
 * Holt neue Mails einer Quelle, jede für sich aufgenommen (fetch-folder.ts, all-folders.ts). Ein Fehler steht in letzter_fehler; das Passwort steht nirgends im Klartext.
 * Ist eine Aktion eingestellt, kommt jede Mail erst nach ihrer Aufnahme in die Warteschlange (queueMailboxAction).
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
  await assertActive(db, quelleId);
  const [q] = await db.select().from(quellen).where(eq(quellen.id, quelleId));
  if (!q) throw new Error("Quelle nicht gefunden");
  const akteur = quellenAkteur(q);
  const ergebnis: AbrufErgebnis = { neu: 0, doppelt: 0, anhaengeVorhanden: 0, fehler: null };
  // Stand nur fortschreiben, solange das Postfach noch dort liegt, wo der Abruf begann (sonst hat ein Ändern ihn zurückgesetzt)
  // und dieser Lauf die Sperre hält (sonst schreibt ein verdrängter Lauf über den Stand des anderen)
  const unveraendert = and(
    sql`exists (select 1 from abruf_sperren where quelle_id = ${q.id} and inhaber = ${inhaber})`,
    eq(quellen.id, q.id),
    eq(quellen.host, q.host),
    eq(quellen.port, q.port),
    eq(quellen.benutzer, q.benutzer),
    eq(quellen.ordner, q.ordner),
  );
  // Erst nach der Aufnahme (Transaktion festgeschrieben) vorgemerkt; scheitert die Aufnahme, gibt es keine Aktion
  const aufnehmen = async (roh: Uint8Array, adresse: MailboxMessageAddress) => {
    // Hat ein anderer Abruf die Sperre übernommen, nimmt dieser nichts mehr auf. Ein Datenbankfehler trägt die Anweisung samt Parametern: nur ein fester Satz geht ins Ergebnis und ins Audit-Log
    const gehalten = await herzschlag(db, q.id, inhaber).catch(() => {
      throw new Error("Die Sperre des Abrufs ließ sich nicht prüfen");
    });
    if (!gehalten) throw new Error("Ein anderer Abruf hat das Postfach übernommen");
    await assertActive(db, q.id);
    if (q.firmenpostfachId) await assertCompanyMailbox(db, q.id);
    // Aus dem Archiv zurückgelegt: Der Mailserver kann sie umgeschrieben haben, und keine Aktion darf sie wieder wegräumen
    const returned = await returnedMail(db, q, roh, adresse);
    if (returned?.archived) return void ergebnis.doppelt++;
    const { id, neu, anhaengeVorhanden } = await mailAufnehmen(umgebung, roh, "mail", akteur);
    ergebnis.anhaengeVorhanden += anhaengeVorhanden;
    ergebnis[neu ? "neu" : "doppelt"]++;
    if (q.aktion === "keine" || returned || isReturnFolder(adresse.folder, postfach?.praefix)) return;
    // Was schon im Zielordner liegt, bekäme dort bei jedem Verschieben eine neue UID und käme endlos wieder
    if (q.aktion === "verschieben" && adresse.folder === q.aktionZiel) return;
    // Nach einem Wechsel der Adresse gelten UID und Benutzer nicht mehr: nichts vormerken, was dem alten Postfach gehörte.
    // Die Zeile bleibt bis zum Ende gesperrt (for share), ein gleichzeitiges Ändern (for update) wartet darauf.
    await mitAkteur(db, akteur, async (tx) => {
      const [dort] = await tx.select({ id: quellen.id }).from(quellen).where(unveraendert).for("share");
      if (dort) await queueMailboxAction(tx, { sourceId: q.id, documentId: id, raw: roh, ...adresse });
    });
  };
  let postfach: Postfach | null = null;
  const geheimnisse: string[] = [];
  try {
    // Das gespeicherte Geheimnis (Passwort oder Refresh-Token) gilt auch, wenn schon zugangZu scheitert
    geheimnisse.push(await geheimnisZu(db, schluessel, q));
    const standSetzen = (stand: Partial<QuelleZeile>, mit?: (tx: Tx) => Promise<unknown>) =>
      mitAkteur(db, akteur, async (tx) => {
        const [da] = await tx.update(quellen).set(stand).where(unveraendert).returning({ id: quellen.id });
        if (da) await mit?.(tx);
      });
    const mitKennung = (roh: Uint8Array, jmapId: string) => aufnehmen(roh, { folder: q.ordner, jmapId });
    const schritte = { aufnehmen: mitKennung, speichern: standSetzen };
    if (q.art === "gmail") {
      if ((await fetchGmailSource(db, q, geheimnisse[0]!, schritte, optionen)).unfertig) ergebnis.unfertig = true;
      return ergebnis;
    }
    const zugang = await zugangZu(db, schluessel, q, akteur, optionen);
    geheimnisse.push(zugang.passwort, zugang.accessToken ?? "", zugang.refreshToken ?? "");
    if (q.art === "jmap") {
      if ((await fetchJmapSource(db, q, zugang, schritte, optionen)).unfertig) ergebnis.unfertig = true;
      return ergebnis;
    }
    postfach = await oeffnen(zugang);
    if (q.alleOrdner) await fetchAllFolders({ db, q, inhaber, geheimnisse }, postfach, aufnehmen);
    else {
      const ort = { quelleId: q.id, ordner: q.ordner, uidValidity: postfach.uidValidity };
      await fetchFolder({ db, postfach, ort, aufnehmen, speichern: standSetzen }, q);
    }
  } catch (err) {
    if (err instanceof MailboxInactiveError) ergebnis.deaktiviert = true;
    // Nie das Objekt, nie die Rohantwort des Servers: bei erkanntem Grund ein fester Satz
    else ergebnis.fehler = abrufFehler(err, geheimnisse);
  } finally {
    await postfach?.schliessen().catch(() => {});
    await mitAkteur(db, akteur, (tx) =>
      tx
        .update(quellen)
        .set({
          letzterAbruf: new Date(),
          letzterFehler: ergebnis.fehler,
          abrufUnfertig: ergebnis.unfertig ?? false,
          mailAngekommen: q.mailAngekommen || ergebnis.neu + ergebnis.doppelt > 0,
          ...(ergebnis.fehler || ergebnis.deaktiviert ? {} : { letzterErfolg: new Date() }),
        })
        .where(unveraendert),
    );
  }
  return ergebnis;
}

/**
 * Ruft alle aktiven Quellen nacheinander ab; danach die fälligen Aktionen im Postfach. Scheitert eine Quelle ganz (etwa
 * weil sie inzwischen entfernt ist), kommen die übrigen trotzdem dran; eine inzwischen deaktivierte lässt er aus.
 */
export async function alleAbrufen(
  umgebung: Umgebung,
  schluessel: Buffer,
  oeffnen: Oeffnen,
  optionen: AbrufOptionen = {},
) {
  const aktive = (await listen(umgebung.db)).filter((q) => q.aktiv);
  const ergebnisse: Record<string, AbrufErgebnis & { aktionen: MailboxActionResult }> = {};
  for (const q of aktive) {
    try {
      const abruf = await abrufen(umgebung, schluessel, q.id, oeffnen, optionen);
      const aktionen = await runMailboxActions(umgebung, schluessel, q.id, oeffnen, optionen);
      ergebnisse[q.name] = { ...abruf, aktionen };
    } catch (err) {
      if (err instanceof MailboxInactiveError) continue;
      console.error(`Abruf der Quelle ${q.id} abgebrochen: ${abrufFehler(err, [])}`);
    }
  }
  return ergebnisse;
}
