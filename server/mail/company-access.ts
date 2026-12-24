import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { CompanyAccessCheckReason, CompanyMailbox, CompanyMailboxes } from "../../shared/api/operations.ts";
import { decrypt, encrypt } from "../crypto.ts";
import { mitAkteur, type Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { companyAccess, companyMailboxes, quellen } from "../db/schema.ts";
import type { Oeffnen, Zugang } from "./abruf.ts";
import { applyDirectory } from "./company-sync.ts";
import { type DirectoryMailbox, GRAPH_SCOPE, listMicrosoftMailboxes } from "./microsoft-directory.ts";
import { type Abfragen, type AnbieterKonfig, appToken } from "./oauth.ts";
import { bereinigen, fehlerGrund, GRUND_MELDUNG, imapPruefen } from "./pruefen.ts";

/*
 * Zugang einer Firma zu allen ihren Postfächern in Microsoft 365 (docs/eingang.md): Statt dass sich jede Person anmeldet,
 * meldet sich die App des Betreibers mit eigenem Geheimnis an. Die Liste der Postfächer kommt aus Microsoft Graph, die
 * Mails per IMAP mit IMAP.AccessAsApp, damit der vorhandene Abruf (abruf.ts) sie holt. In welche Postfächer Exchange die
 * App lässt, bestimmt der Admin je Postfach (Add-MailboxPermission).
 */

const IMAP_SCOPE = "https://outlook.office365.com/.default";

const TENANT = /^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-z0-9-]+(\.[a-z0-9-]+)+)$/;

export const CompanyAccessInput = z.object({
  /**
   * ID oder Domain eines Mandanten; „common“ gibt es ohne Anmeldung einer Person nicht. Immer klein, damit dieselbe ID in
   * anderer Schreibweise nicht als anderer Mandant gilt
   */
  mandant: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(TENANT, { message: "ID oder Domain des Mandanten, etwa firma.onmicrosoft.com" }),
  clientId: z.guid({ message: "Die Anwendungs-ID ist eine Kennung wie 00000000-0000-0000-0000-000000000000" }),
  geheimnis: z.string().trim().min(1).max(1000),
  /** Daran prüft Belegt vor dem Speichern, ob die App Postfächer öffnen darf */
  postfach: z.email(),
});
type AccessInput = z.infer<typeof CompanyAccessInput>;

/** App eines Firmenzugangs mit entschlüsseltem Geheimnis und ob es das Postfach beim Anbieter noch gibt */
export interface CompanyApp {
  app: AnbieterKonfig;
  verschwunden: boolean;
}

type AccessRow = typeof companyAccess.$inferSelect;

/** Ein Zustand des Firmenzugangs, den der Inhaber beheben kann; die Meldung geht so an ihn */
export class CompanyAccessError extends Error {}
export const NO_COMPANY_ACCESS =
  "Der Firmenzugang zu diesem Postfach ist entfernt. Richte ihn neu ein und binde es dort wieder an.";

export function companyApp(schluessel: Buffer, z: AccessRow): AnbieterKonfig {
  try {
    return {
      clientId: z.clientId,
      clientSecret: decrypt(schluessel, z.ciphertext).toString(),
      tenant: z.mandant,
    };
  } catch {
    throw new CompanyAccessError(
      "Das Geheimnis der App lässt sich nicht entschlüsseln, vermutlich hat sich BELEGT_SCHLUESSEL geändert. Gib es unter „Firmenzugang ändern“ neu ein.",
    );
  }
}

export async function loadCompanyApp(db: Datenbank, schluessel: Buffer, mailboxId: string): Promise<CompanyApp> {
  const [z] = await db
    .select({ zugang: companyAccess, verschwundenAm: companyMailboxes.verschwundenAm })
    .from(companyMailboxes)
    .innerJoin(companyAccess, eq(companyAccess.id, companyMailboxes.zugangId))
    .where(eq(companyMailboxes.id, mailboxId));
  if (!z) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  return { app: companyApp(schluessel, z.zugang), verschwunden: z.verschwundenAm !== null };
}

const MAILBOX_GONE = "Das Postfach gibt es bei Microsoft 365 nicht mehr";

/**
 * Wirft, wenn das Postfach einer Quelle inzwischen verschwunden oder ihr Zugang entfernt ist: Ein Abruf kann Stunden
 * laufen, seine Verbindung überlebt beides
 */
export async function assertCompanyMailbox(db: Datenbank, quelleId: string) {
  const [p] = await db
    .select({ verschwundenAm: companyMailboxes.verschwundenAm })
    .from(quellen)
    .innerJoin(companyMailboxes, eq(companyMailboxes.id, quellen.firmenpostfachId))
    .where(eq(quellen.id, quelleId));
  if (!p) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  if (p.verschwundenAm) throw new CompanyAccessError(MAILBOX_GONE);
}

/** Access-Token für den Abruf. Ein verschwundenes Postfach holt Belegt nicht mehr: Seine Adresse kann neu vergeben sein */
export async function companyMailboxToken({ app, verschwunden }: CompanyApp, abfragen?: Abfragen): Promise<string> {
  if (verschwunden) throw new CompanyAccessError(MAILBOX_GONE);
  return appToken("microsoft", app, IMAP_SCOPE, abfragen);
}

export const COMPANY_MAIL_SERVER = { host: "outlook.office365.com", port: 993, tls: true };
export const companyMailboxLogin = (adresse: string, accessToken: string): Zugang => ({
  ...COMPANY_MAIL_SERVER,
  benutzer: adresse,
  passwort: "",
  ordner: "INBOX",
  accessToken,
});

/** Die Liste der Postfächer beim Anbieter */
export const loadDirectory = async (app: AnbieterKonfig, abfragen?: Abfragen): Promise<DirectoryMailbox[]> =>
  listMicrosoftMailboxes(await appToken("microsoft", app, GRAPH_SCOPE, abfragen), abfragen);

export interface CheckOptions {
  oeffnen: Oeffnen;
  abfragen?: Abfragen;
  zeitMs?: number;
}

const CHECK_MESSAGES: Record<CompanyAccessCheckReason, string> = {
  app: "Die Anmeldung der App bei Microsoft ist fehlgeschlagen",
  verzeichnis: "Belegt darf die Liste der Postfächer nicht lesen",
  postfach: "Belegt kann das Postfach zum Prüfen nicht öffnen",
};
type CheckFailure = { fehler: string; grund: CompanyAccessCheckReason; details: string };

/** Prüft der Reihe nach App, Liste und das genannte Postfach; schreibt nichts */
async function checkAccess(
  app: AnbieterKonfig,
  postfach: string,
  { oeffnen, abfragen, zeitMs }: CheckOptions,
): Promise<DirectoryMailbox[] | CheckFailure> {
  const attempt = async <T>(
    grund: CompanyAccessCheckReason,
    tun: () => Promise<T>,
    geheim: string[] = [],
  ): Promise<{ wert: T } | CheckFailure> => {
    try {
      return { wert: await tun() };
    } catch (err) {
      const art = fehlerGrund(err);
      const details =
        art === "unbekannt" || art === "ordner" ? bereinigen(err, [app.clientSecret, ...geheim]) : GRUND_MELDUNG[art];
      return { fehler: CHECK_MESSAGES[grund], grund, details };
    }
  };
  const graph = await attempt("app", () => appToken("microsoft", app, GRAPH_SCOPE, abfragen));
  if ("fehler" in graph) return graph;
  const liste = await attempt("verzeichnis", () => listMicrosoftMailboxes(graph.wert, abfragen), [graph.wert]);
  if ("fehler" in liste) return liste;
  const imap = await attempt("app", () => appToken("microsoft", app, IMAP_SCOPE, abfragen));
  if ("fehler" in imap) return imap;
  const auf = await attempt("postfach", () => imapPruefen(companyMailboxLogin(postfach, imap.wert), oeffnen, zeitMs), [
    imap.wert,
  ]);
  return "fehler" in auf ? auf : liste.wert;
}

/** Noch aktive Postfächer hängen am Zugang; belegt ist der Mandant, wie er eingetragen ist */
export type InUse = { belegt: string };

const lockAccess = (tx: Tx) =>
  tx.select().from(companyAccess).where(eq(companyAccess.anbieter, "microsoft")).for("update");

/** Auch ein Postfach, das im selben Moment angebunden wird, hält den Zugang (Fremdschlüssel); die Transaktion ist dann zurück */
async function unlessConnected<T>(db: Datenbank, tun: () => Promise<T>): Promise<T | InUse> {
  try {
    return await tun();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) !== "23503") throw err;
    const [z] = await db.select({ mandant: companyAccess.mandant }).from(companyAccess);
    return { belegt: z?.mandant ?? "" };
  }
}

/**
 * Löscht Zugang, Geheimnis und Liste. Deaktivierte Quellen daraus bleiben ohne Zugang stehen, denn an ihnen hängt das
 * Protokoll der Aktionen. Die Zeile des Zugangs zuerst sperren, wie der Abgleich (company-sync.ts), sonst Deadlock
 */
async function deleteAccess(tx: Tx, z: AccessRow): Promise<InUse | null> {
  const angebunden = await tx
    .select({ id: quellen.id, aktiv: quellen.aktiv })
    .from(quellen)
    .innerJoin(companyMailboxes, eq(companyMailboxes.id, quellen.firmenpostfachId))
    .where(eq(companyMailboxes.zugangId, z.id))
    .for("update", { of: quellen });
  if (angebunden.some((q) => q.aktiv)) return { belegt: z.mandant };
  const ids = angebunden.map((q) => q.id);
  if (ids.length) await tx.update(quellen).set({ firmenpostfachId: null }).where(inArray(quellen.id, ids));
  await tx.delete(companyAccess).where(eq(companyAccess.id, z.id));
  return null;
}

/**
 * Richtet den Zugang ein oder erneuert ihn (neues Geheimnis, andere App). Erst prüfen, dann speichern. InUse: Ein
 * anderer Mandant geht nicht, solange Postfächer des bisherigen abgerufen werden.
 */
export async function saveCompanyAccess(
  db: Datenbank,
  schluessel: Buffer,
  eingabe: AccessInput,
  akteur: string,
  optionen: CheckOptions,
): Promise<"ok" | InUse | CheckFailure> {
  const { mandant, clientId, geheimnis, postfach } = eingabe;
  const liste = await checkAccess({ clientId, clientSecret: geheimnis, tenant: mandant }, postfach, optionen);
  if ("fehler" in liste) return liste;
  const felder = { mandant, clientId, ciphertext: encrypt(schluessel, Buffer.from(geheimnis)) };
  return unlessConnected(db, () =>
    mitAkteur(db, akteur, async (tx) => {
      const [alt] = await lockAccess(tx);
      if (alt?.mandant === mandant) {
        await tx.update(companyAccess).set(felder).where(eq(companyAccess.id, alt.id));
        await applyDirectory(tx, alt.id, liste, { ersteListe: false, jetzt: new Date() });
        return "ok" as const;
      }
      const belegt = alt && (await deleteAccess(tx, alt));
      if (belegt) return belegt;
      const [neu] = await tx
        .insert(companyAccess)
        .values({ anbieter: "microsoft", ...felder })
        .returning();
      await applyDirectory(tx, neu!.id, liste, { ersteListe: true, jetzt: new Date() });
      return "ok" as const;
    }),
  );
}

/** Entfernt Zugang, Geheimnis und Liste; InUse, solange noch ein Postfach daraus abgerufen wird */
export const removeCompanyAccess = (db: Datenbank, akteur: string): Promise<"entfernt" | "unbekannt" | InUse> =>
  unlessConnected(db, () =>
    mitAkteur(db, akteur, async (tx) => {
      const [z] = await lockAccess(tx);
      if (!z) return "unbekannt" as const;
      return (await deleteAccess(tx, z)) ?? ("entfernt" as const);
    }),
  );

/** Zugang ohne Geheimnis und die Liste der Postfächer mit ihren angebundenen Ordnern */
export async function loadCompanyMailboxes(db: Datenbank): Promise<CompanyMailboxes> {
  const [z] = await db.select().from(companyAccess);
  if (!z) return { zugang: null, postfaecher: [] };
  const { ciphertext: _, ...zugang } = z;
  const postfaecher = await db
    .select({
      id: companyMailboxes.id,
      adresse: companyMailboxes.adresse,
      name: companyMailboxes.name,
      gefundenAm: companyMailboxes.gefundenAm,
      verschwundenAm: companyMailboxes.verschwundenAm,
      gesehen: companyMailboxes.gesehen,
      ordner: sql<
        string[]
      >`array(select q.ordner from quellen q where q.firmenpostfach_id = firmenpostfaecher.id and not q.alle_ordner
                                   order by q.erstellt_am, q.ordner <> 'INBOX', q.ordner)`,
      deaktiviert: sql<string[]>`array(select q.ordner from quellen q
                                        where q.firmenpostfach_id = firmenpostfaecher.id
                                          and not q.aktiv and not q.alle_ordner
                                        order by q.erstellt_am, q.ordner <> 'INBOX', q.ordner)`,
      alleOrdner: sql<CompanyMailbox["alleOrdner"]>`(select case when q.aktiv then 'aktiv' else 'deaktiviert' end
                                                      from quellen q
                                                      where q.firmenpostfach_id = firmenpostfaecher.id
                                                        and q.alle_ordner)`,
    })
    .from(companyMailboxes)
    .orderBy(sql`lower(${companyMailboxes.name})`, companyMailboxes.adresse);
  return { zugang, postfaecher };
}
