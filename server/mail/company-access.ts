import { count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { CompanyAccessCheckReason, CompanyMailboxes } from "../../shared/api/operations.ts";
import { decrypt, encrypt } from "../crypto.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { companyAccess, companyMailboxes, quellen } from "../db/schema.ts";
import type { Oeffnen, Zugang } from "./abruf.ts";
import { applyDirectory } from "./company-sync.ts";
import { type DirectoryMailbox, GRAPH_SCOPE, listMicrosoftMailboxes } from "./microsoft-directory.ts";
import { type Abfragen, type AnbieterKonfig, appToken, endpunkte } from "./oauth.ts";
import { bereinigen, fehlerGrund, GRUND_MELDUNG, imapPruefen } from "./pruefen.ts";

/*
 * Zugang einer Firma zu allen ihren Postfächern in Microsoft 365 (docs/eingang.md): Statt dass sich jede Person anmeldet,
 * meldet sich die App des Betreibers mit eigenem Geheimnis an. Die Liste der Postfächer kommt aus Microsoft Graph, die
 * Mails per IMAP mit IMAP.AccessAsApp, damit der vorhandene Abruf (abruf.ts) sie holt. In welche Postfächer Exchange die
 * App lässt, bestimmt der Admin je Postfach (Add-MailboxPermission).
 */

const IMAP_SCOPE = "https://outlook.office365.com/.default";

export const CompanyAccessInput = z.object({
  /** ID oder Domain eines Mandanten; „common“ gibt es ohne Anmeldung einer Person nicht */
  mandant: z.union(
    [
      z.guid(),
      z
        .string()
        .trim()
        .toLowerCase()
        .max(253)
        .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/),
    ],
    { message: "ID oder Domain des Mandanten, etwa firma.onmicrosoft.com" },
  ),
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

export const companyApp = (schluessel: Buffer, z: AccessRow): AnbieterKonfig => ({
  clientId: z.clientId,
  clientSecret: decrypt(schluessel, z.ciphertext).toString(),
  tenant: z.mandant,
});

export async function loadCompanyApp(db: Datenbank, schluessel: Buffer, mailboxId: string): Promise<CompanyApp> {
  const [z] = await db
    .select({ zugang: companyAccess, verschwundenAm: companyMailboxes.verschwundenAm })
    .from(companyMailboxes)
    .innerJoin(companyAccess, eq(companyAccess.id, companyMailboxes.zugangId))
    .where(eq(companyMailboxes.id, mailboxId));
  if (!z) throw new Error("Der Zugang der Firma ist nicht mehr eingerichtet");
  return { app: companyApp(schluessel, z.zugang), verschwunden: z.verschwundenAm !== null };
}

/** Access-Token für den Abruf. Ein verschwundenes Postfach holt Belegt nicht mehr: Seine Adresse kann neu vergeben sein */
export async function companyMailboxToken({ app, verschwunden }: CompanyApp, abfragen?: Abfragen): Promise<string> {
  if (verschwunden) throw new Error("Das Postfach gibt es bei Microsoft 365 nicht mehr");
  return appToken("microsoft", app, IMAP_SCOPE, abfragen);
}

export const companyMailboxLogin = (app: AnbieterKonfig, adresse: string, accessToken: string): Zugang => ({
  host: endpunkte("microsoft", app).host,
  port: 993,
  tls: true,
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
  const auf = await attempt(
    "postfach",
    () => imapPruefen(companyMailboxLogin(app, postfach, imap.wert), oeffnen, zeitMs),
    [imap.wert],
  );
  return "fehler" in auf ? auf : liste.wert;
}

/**
 * Richtet den Zugang ein oder erneuert ihn (neues Geheimnis, andere App). Erst prüfen, dann speichern. „belegt“: Ein
 * anderer Mandant geht nicht, solange Postfächer des bisherigen angebunden sind; ihre Quellen zeigten sonst ins Leere.
 */
export async function saveCompanyAccess(
  db: Datenbank,
  schluessel: Buffer,
  eingabe: AccessInput,
  akteur: string,
  optionen: CheckOptions,
): Promise<"ok" | "belegt" | CheckFailure> {
  const { mandant, clientId, geheimnis, postfach } = eingabe;
  const liste = await checkAccess({ clientId, clientSecret: geheimnis, tenant: mandant }, postfach, optionen);
  if ("fehler" in liste) return liste;
  const felder = { mandant, clientId, ciphertext: encrypt(schluessel, Buffer.from(geheimnis)) };
  return mitAkteur(db, akteur, async (tx) => {
    const [alt] = await tx.select().from(companyAccess).where(eq(companyAccess.anbieter, "microsoft")).for("update");
    if (alt?.mandant === mandant) {
      await tx.update(companyAccess).set(felder).where(eq(companyAccess.id, alt.id));
      await applyDirectory(tx, alt.id, liste, { ersteListe: false, jetzt: new Date() });
      return "ok";
    }
    if (alt) {
      const [n] = await tx.select({ n: count() }).from(quellen).where(sql`${quellen.firmenpostfachId} is not null`);
      if (n!.n) return "belegt";
      await tx.delete(companyAccess).where(eq(companyAccess.id, alt.id));
    }
    const [neu] = await tx
      .insert(companyAccess)
      .values({ anbieter: "microsoft", ...felder })
      .returning();
    await applyDirectory(tx, neu!.id, liste, { ersteListe: true, jetzt: new Date() });
    return "ok";
  });
}

/** Entfernt Zugang, Geheimnis und Liste; „belegt“, solange noch ein Postfach daraus angebunden ist (Fremdschlüssel) */
export async function removeCompanyAccess(db: Datenbank, akteur: string): Promise<"entfernt" | "unbekannt" | "belegt"> {
  try {
    const weg = await mitAkteur(db, akteur, (tx) => tx.delete(companyAccess).returning({ id: companyAccess.id }));
    return weg.length ? "entfernt" : "unbekannt";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === "23503") return "belegt";
    throw err;
  }
}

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
      ordner: sql<string[]>`array(select q.ordner from quellen q where q.firmenpostfach_id = firmenpostfaecher.id
                                   order by q.erstellt_am, q.ordner <> 'INBOX', q.ordner)`,
    })
    .from(companyMailboxes)
    .orderBy(sql`lower(${companyMailboxes.name})`, companyMailboxes.adresse);
  return { zugang, postfaecher };
}
