import { eq, inArray, sql } from "drizzle-orm";
import type { CompanyMailbox, CompanyMailboxes } from "../../shared/api/operations.ts";
import { decrypt, encrypt } from "../crypto.ts";
import { type Transaction, withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { companyAccess, companyMailboxes, mailboxSourcesTable } from "../db/schema.ts";
import { CompanyAccessError, NO_COMPANY_ACCESS } from "./company-access-error.ts";
import {
  type AccessDraft,
  type CheckFailure,
  type CheckOptions,
  COMPANY_PROVIDERS,
  type CompanyProvider,
  checkAccess,
} from "./company-providers.ts";
import { applyDirectory } from "./company-sync.ts";
import type { OAuthProviderConfig } from "./oauth.ts";

/*
 * Zugang einer Firma zu allen ihren Postfächern in Microsoft 365 oder Google Workspace (docs/firmenpostfaecher.md), je Anbieter
 * höchstens einer: Statt dass sich jede Person anmeldet, meldet sich Belegt mit dem hinterlegten Zugang an. Was sich je
 * Anbieter unterscheidet, steht in company-providers.ts.
 */

type AccessRow = typeof companyAccess.$inferSelect;

export function companyApp(schluessel: Buffer, z: AccessRow): OAuthProviderConfig {
  try {
    return {
      clientId: z.clientId,
      clientSecret: decrypt(schluessel, z.ciphertext).toString(),
      tenant: z.mandant,
    };
  } catch {
    throw new CompanyAccessError(
      "Das Geheimnis des Zugangs lässt sich nicht entschlüsseln, vermutlich hat sich BELEGT_SCHLUESSEL geändert. Gib es unter „Firmenzugang ändern“ neu ein.",
    );
  }
}

const mailboxGone = (anbieter: CompanyProvider) =>
  new CompanyAccessError(`Das Postfach gibt es bei ${COMPANY_PROVIDERS[anbieter].name} nicht mehr`);

/** Zugang mit entschlüsseltem Geheimnis zu einem Postfach. Ein verschwundenes holt Belegt nicht mehr: Seine Adresse kann neu vergeben sein */
export async function loadCompanyApp(
  db: Database,
  schluessel: Buffer,
  mailboxId: string,
): Promise<{ anbieter: CompanyProvider; app: OAuthProviderConfig }> {
  const [z] = await db
    .select({ zugang: companyAccess, verschwundenAm: companyMailboxes.verschwundenAm })
    .from(companyMailboxes)
    .innerJoin(companyAccess, eq(companyAccess.id, companyMailboxes.zugangId))
    .where(eq(companyMailboxes.id, mailboxId));
  if (!z) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  if (z.verschwundenAm) throw mailboxGone(z.zugang.anbieter);
  return { anbieter: z.zugang.anbieter, app: companyApp(schluessel, z.zugang) };
}

/**
 * Wirft, wenn das Postfach einer Quelle inzwischen verschwunden oder ihr Zugang entfernt ist: Ein Abruf kann Stunden
 * laufen, seine Verbindung überlebt beides
 */
export async function assertCompanyMailbox(db: Database, quelleId: string) {
  const [p] = await db
    .select({ verschwundenAm: companyMailboxes.verschwundenAm, anbieter: companyAccess.anbieter })
    .from(mailboxSourcesTable)
    .innerJoin(companyMailboxes, eq(companyMailboxes.id, mailboxSourcesTable.firmenpostfachId))
    .innerJoin(companyAccess, eq(companyAccess.id, companyMailboxes.zugangId))
    .where(eq(mailboxSourcesTable.id, quelleId));
  if (!p) throw new CompanyAccessError(NO_COMPANY_ACCESS);
  if (p.verschwundenAm) throw mailboxGone(p.anbieter);
}

/** Noch aktive Postfächer hängen am Zugang; belegt ist der Mandant, wie er eingetragen ist */
export type InUse = { belegt: string };

const lockAccess = (tx: Transaction, anbieter: CompanyProvider) =>
  tx.select().from(companyAccess).where(eq(companyAccess.anbieter, anbieter)).for("update");

/** Auch ein Postfach, das im selben Moment angebunden wird, hält den Zugang (Fremdschlüssel); die Transaktion ist dann zurück */
async function unlessConnected<T>(db: Database, anbieter: CompanyProvider, tun: () => Promise<T>): Promise<T | InUse> {
  try {
    return await tun();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) !== "23503") throw err;
    const [z] = await db
      .select({ mandant: companyAccess.mandant })
      .from(companyAccess)
      .where(eq(companyAccess.anbieter, anbieter));
    return { belegt: z?.mandant ?? "" };
  }
}

/**
 * Löscht Zugang, Geheimnis und Liste. Deaktivierte Quellen daraus bleiben ohne Zugang stehen, denn an ihnen hängt das
 * Protokoll der Aktionen. Die Zeile des Zugangs zuerst sperren, wie der Abgleich (company-sync.ts), sonst Deadlock
 */
async function deleteAccess(tx: Transaction, z: AccessRow): Promise<InUse | null> {
  const angebunden = await tx
    .select({ id: mailboxSourcesTable.id, aktiv: mailboxSourcesTable.aktiv })
    .from(mailboxSourcesTable)
    .innerJoin(companyMailboxes, eq(companyMailboxes.id, mailboxSourcesTable.firmenpostfachId))
    .where(eq(companyMailboxes.zugangId, z.id))
    .for("update", { of: mailboxSourcesTable });
  if (angebunden.some((q) => q.aktiv)) return { belegt: z.mandant };
  const ids = angebunden.map((q) => q.id);
  if (ids.length)
    await tx.update(mailboxSourcesTable).set({ firmenpostfachId: null }).where(inArray(mailboxSourcesTable.id, ids));
  await tx.delete(companyAccess).where(eq(companyAccess.id, z.id));
  return null;
}

/**
 * Richtet den Zugang ein oder erneuert ihn (neues Geheimnis, andere App). Erst prüfen, dann speichern. InUse: Ein
 * anderer Mandant geht nicht, solange Postfächer des bisherigen abgerufen werden.
 */
export async function saveCompanyAccess(
  db: Database,
  schluessel: Buffer,
  anbieter: CompanyProvider,
  eingabe: AccessDraft,
  akteur: string,
  optionen: CheckOptions,
): Promise<"ok" | InUse | CheckFailure> {
  const { mandant, clientId, geheimnis, postfach } = eingabe;
  const liste = await checkAccess(anbieter, { clientId, clientSecret: geheimnis, tenant: mandant }, postfach, optionen);
  if ("fehler" in liste) return liste;
  const felder = { mandant, clientId, ciphertext: encrypt(schluessel, Buffer.from(geheimnis)) };
  return unlessConnected(db, anbieter, () =>
    withActor(db, akteur, async (tx) => {
      const [alt] = await lockAccess(tx, anbieter);
      if (alt?.mandant === mandant) {
        await tx.update(companyAccess).set(felder).where(eq(companyAccess.id, alt.id));
        await applyDirectory(tx, alt.id, liste, { ersteListe: false, jetzt: new Date() });
        return "ok" as const;
      }
      const belegt = alt && (await deleteAccess(tx, alt));
      if (belegt) return belegt;
      const [neu] = await tx
        .insert(companyAccess)
        .values({ anbieter, ...felder })
        .returning();
      await applyDirectory(tx, neu!.id, liste, { ersteListe: true, jetzt: new Date() });
      return "ok" as const;
    }),
  );
}

/** Entfernt Zugang, Geheimnis und Liste; InUse, solange noch ein Postfach daraus abgerufen wird */
export const removeCompanyAccess = (
  db: Database,
  anbieter: CompanyProvider,
  akteur: string,
): Promise<"entfernt" | "unbekannt" | InUse> =>
  unlessConnected(db, anbieter, () =>
    withActor(db, akteur, async (tx) => {
      const [z] = await lockAccess(tx, anbieter);
      if (!z) return "unbekannt" as const;
      return (await deleteAccess(tx, z)) ?? ("entfernt" as const);
    }),
  );

/** Zugang ohne Geheimnis und die Liste der Postfächer mit ihren angebundenen Ordnern */
export async function loadCompanyMailboxes(db: Database, anbieter: CompanyProvider): Promise<CompanyMailboxes> {
  const [z] = await db.select().from(companyAccess).where(eq(companyAccess.anbieter, anbieter));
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
    .where(eq(companyMailboxes.zugangId, z.id))
    .orderBy(sql`lower(${companyMailboxes.name})`, companyMailboxes.adresse);
  return { zugang, postfaecher };
}
