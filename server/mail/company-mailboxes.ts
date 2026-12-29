import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { COMPANY_FOLDERS, type CompanyFolder, type CompanyFolderChoice } from "../../shared/api/operations.ts";
import { decrypt } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { companyAccess, companyMailboxes, mailboxSourcesTable } from "../db/schema.ts";
import {
  type CheckReason,
  classifyMailboxError,
  describePollError,
  REASON_MESSAGES,
  sanitizeMailboxError,
} from "./check-connection.ts";
import { companyApp, loadCompanyApp } from "./company-access.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { type CheckOptions, COMPANY_PROVIDERS, type CompanyProvider } from "./company-providers.ts";
import { applyDirectory, dropForgottenMailboxes, recordSyncError } from "./company-sync.ts";
import type { OAuthFetch } from "./oauth.ts";
import type { Folder } from "./polling.ts";

/** Fällig nach 23 statt 24 Stunden, damit ein neues Postfach sicher am nächsten Tag gemeldet ist */
const SYNC_INTERVAL_MS = 23 * 3_600_000;

/**
 * Täglicher Abgleich im Worker (nurFaellig) oder auf Klick. Scheitert er, bleibt die Liste, wie sie ist, und der Fehler
 * steht am Zugang. null: nichts zu tun.
 */
export async function syncCompanyMailboxes(
  db: Database,
  schluessel: Buffer,
  anbieter: CompanyProvider,
  akteur: string,
  {
    abfragen,
    nurFaellig = false,
    jetzt = new Date(),
  }: { abfragen?: OAuthFetch; nurFaellig?: boolean; jetzt?: Date } = {},
): Promise<{ fehler: string | null } | null> {
  const [z] = await db.select().from(companyAccess).where(eq(companyAccess.anbieter, anbieter));
  if (!z || (nurFaellig && jetzt.getTime() - z.abgeglichenAm.getTime() < SYNC_INTERVAL_MS)) return null;
  try {
    const liste = await COMPANY_PROVIDERS[anbieter].liste(companyApp(schluessel, z), abfragen);
    await withActor(db, akteur, (tx) => applyDirectory(tx, z.id, liste, { ersteListe: false, jetzt }));
    return { fehler: null };
  } catch (err) {
    const geheim = (() => {
      try {
        return [decrypt(schluessel, z.ciphertext).toString()];
      } catch {
        return [];
      }
    })();
    const fehler = describePollError(err, geheim);
    await withActor(db, akteur, (tx) => recordSyncError(tx, z.id, fehler));
    return { fehler };
  }
}

export const SeenInput = z.object({ ids: z.array(z.uuid()).min(1).max(1000) });

/** Der Inhaber hat den Hinweis auf neue oder verschwundene Postfächer gelesen */
export const markMailboxesSeen = (db: Database, ids: string[], akteur: string) =>
  withActor(db, akteur, async (tx) => {
    await tx
      .update(companyMailboxes)
      .set({ gesehen: true })
      .where(and(inArray(companyMailboxes.id, ids), eq(companyMailboxes.gesehen, false)));
    await dropForgottenMailboxes(tx);
  });

export const ConnectInput = z.object({
  ordner: z.union([z.literal("alle"), z.array(z.enum(COMPANY_FOLDERS)).min(1).max(COMPANY_FOLDERS.length)]),
});

const FOLDER_LABEL: Record<CompanyFolder, string> = { posteingang: "Posteingang", gesendet: "Gesendet" };

/** Pfad des Ordners und der Name der Quelle hinter der Adresse; null: Der Ordner für Gesendetes fehlt */
function chosenFolders(wahl: CompanyFolderChoice, ordner: Folder[]): Map<string, string> | null {
  // Der Posteingang steht für das ganze Postfach: Ihn öffnet der Abruf zuerst (all-folders.ts)
  if (wahl === "alle") return new Map([["INBOX", "alle Ordner"]]);
  const gesendet = wahl.includes("gesendet") ? ordner.filter((o) => o.gesendet) : [];
  if (wahl.includes("gesendet") && !gesendet.length) return null;
  return new Map([
    ...(wahl.includes("posteingang") ? [["INBOX", FOLDER_LABEL.posteingang] as const] : []),
    ...gesendet.map(
      (o) => [o.id, gesendet.length > 1 ? `${FOLDER_LABEL.gesendet}, ${o.pfad}` : FOLDER_LABEL.gesendet] as const,
    ),
  ]);
}

const freeName = (name: string, vergeben: ReadonlySet<string>, n = 1): string => {
  const kandidat = n === 1 ? name : `${name} ${n}`;
  return vergeben.has(kandidat) ? freeName(name, vergeben, n + 1) : kandidat;
};

type ConnectFailure = { fehler: string; grund: CheckReason; details: string };
/** Gewählte Ordner mit ihrem Namen und wie eine Quelle sie abruft */
interface Opened {
  pfade: Map<string, string>;
  quelle: (typeof COMPANY_PROVIDERS)[CompanyProvider]["quelle"];
}

/**
 * Bindet ein Postfach an: mit allen Ordnern als eine Quelle, sonst je Ordner eine; der Worker ruft sie wie jede andere
 * ab. Vorher öffnet Belegt das Postfach und sucht die Ordner für Gesendetes (sent-folders.ts, auch mehrere); scheitert
 * das, legt es nichts an. Schon Angebundenes bleibt, wie es ist; „deaktiviert“, wenn die ganze Wahl schon da ist und
 * der Inhaber sie nur wieder einschalten muss.
 */
export async function connectCompanyMailbox(
  db: Database,
  schluessel: Buffer,
  id: string,
  wahl: CompanyFolderChoice,
  akteur: string,
  optionen: CheckOptions,
): Promise<{ ordner: "alle" | string[] } | "deaktiviert" | ConnectFailure | null> {
  const [p] = await db.select().from(companyMailboxes).where(eq(companyMailboxes.id, id));
  if (!p) return null;
  const geheimnisse: string[] = [];
  const alleOrdner = wahl === "alle";
  const geoeffnet: Opened | ConnectFailure = await (async () => {
    const { anbieter, app } = await loadCompanyApp(db, schluessel, id);
    geheimnisse.push(app.clientSecret);
    const steps = COMPANY_PROVIDERS[anbieter];
    const pfade = chosenFolders(wahl, await steps.ordner(app, p.adresse, optionen, geheimnisse));
    if (pfade) return { pfade, quelle: steps.quelle };
    return { fehler: "Im Postfach fehlt der Ordner für gesendete Mails", grund: "ordner" as const, details: "" };
  })().catch((err: unknown): ConnectFailure => {
    if (err instanceof CompanyAccessError) return { fehler: err.message, grund: "unbekannt" as const, details: "" };
    const grund = classifyMailboxError(err);
    return { fehler: REASON_MESSAGES[grund], grund, details: sanitizeMailboxError(err, geheimnisse) };
  });
  if ("fehler" in geoeffnet) return geoeffnet;
  const { pfade, quelle } = geoeffnet;
  return withActor(db, akteur, async (tx) => {
    // Zwei Klicks zugleich nacheinander; die Zeile gibt es nicht mehr, wenn der Zugang inzwischen entfernt ist
    const [da] = await tx.select().from(companyMailboxes).where(eq(companyMailboxes.id, id)).for("update");
    if (!da) return null;
    const angebunden = await tx
      .select({
        ordner: mailboxSourcesTable.ordner,
        alleOrdner: mailboxSourcesTable.alleOrdner,
        aktiv: mailboxSourcesTable.aktiv,
      })
      .from(mailboxSourcesTable)
      .where(eq(mailboxSourcesTable.firmenpostfachId, id));
    // „Alle Ordner“ umfasst jeden einzelnen, solange es aktiv ist; umgekehrt kommt es zu einzelnen dazu und lässt deren
    // Ordner aus
    const umfasst = angebunden.some((q) => q.alleOrdner && q.aktiv);
    const schonDa = angebunden.filter((q) => (alleOrdner ? q.alleOrdner : !q.alleOrdner && pfade.has(q.ordner)));
    const neue = umfasst ? [] : [...pfade].filter(([pfad]) => !schonDa.some((q) => alleOrdner || q.ordner === pfad));
    if (!umfasst && !neue.length && schonDa.some((q) => !q.aktiv)) return "deaktiviert";
    // Eine deaktivierte Quelle aus einem entfernten Zugang behält ihren Namen; die neue bekommt dann eine Nummer
    const namen = new Set(
      (
        await tx
          .select({ name: mailboxSourcesTable.name })
          .from(mailboxSourcesTable)
          .where(eq(mailboxSourcesTable.benutzer, da.adresse))
      ).map((q) => q.name),
    );
    if (neue.length)
      await tx.insert(mailboxSourcesTable).values(
        neue.map(([ordner, label]) => ({
          name: freeName(`${da.adresse} (${label})`, namen),
          ...quelle,
          benutzer: da.adresse,
          ordner,
          alleOrdner,
          firmenpostfachId: id,
        })),
      );
    if (!da.gesehen) await tx.update(companyMailboxes).set({ gesehen: true }).where(eq(companyMailboxes.id, id));
    // Nur, was Belegt jetzt abruft: Ein deaktivierter Ordner bleibt es, bis der Inhaber ihn wieder einschaltet
    const ruht = (pfad: string) => !umfasst && schonDa.some((q) => !q.aktiv && q.ordner === pfad);
    return { ordner: alleOrdner ? "alle" : [...pfade.keys()].filter((pfad) => !ruht(pfad)) };
  });
}
