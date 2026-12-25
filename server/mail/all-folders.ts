import { and, eq, notInArray, sql } from "drizzle-orm";
import type { FetchedFolder } from "../../shared/api/operations.ts";
import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { mailboxFolders, quellen } from "../db/schema.ts";
import type { Postfach } from "./abruf.ts";
import { CompanyAccessError } from "./company-access-error.ts";
import { type FolderSteps, fetchFolder } from "./fetch-folder.ts";
import type { MailFolder } from "./mail-folders.ts";
import { MailboxInactiveError } from "./mailbox-active.ts";
import { dropMissing } from "./missing-imap.ts";
import { abrufFehler, fehlerGrund } from "./pruefen.ts";

/*
 * Eine Quelle für ein ganzes Postfach (quellen.alle_ordner): ein Abruf über eine Verbindung, der Stand je Ordner in
 * quellen_ordner. Die Ordnerliste kommt bei jedem Abruf neu, damit ein Ordner, den eine Regel in Outlook oder eine Person
 * anlegt, ohne Zutun dazukommt (welche: mail-folders.ts).
 */

type SourceRow = typeof quellen.$inferSelect;

/** Ordner, die eine andere aktive Quelle desselben Postfachs abruft (einzeln angebunden); eine deaktivierte lässt sonst eine Lücke */
async function foldersOfOtherSources(db: Datenbank, q: Pick<SourceRow, "id" | "firmenpostfachId">) {
  if (!q.firmenpostfachId) return new Set<string>();
  const andere = await db
    .select({ ordner: quellen.ordner })
    .from(quellen)
    .where(
      and(eq(quellen.firmenpostfachId, q.firmenpostfachId), eq(quellen.alleOrdner, false), eq(quellen.aktiv, true)),
    );
  return new Set(andere.map((x) => x.ordner));
}

/** Nur der Lauf, der die Sperre hält (abruf-sperre.ts), schreibt den Stand */
const heldBy = (quelleId: string, inhaber: string) =>
  sql`exists (select 1 from abruf_sperren where quelle_id = ${quelleId} and inhaber = ${inhaber})`;

/** Übernimmt die Ordnerliste. Ein umbenannter Ordner ist ein neuer: Seine Mails kommen noch einmal, als doppelt erkannt */
async function saveFolderList(db: Datenbank, quelleId: string, inhaber: string, liste: MailFolder[]) {
  return db.transaction(async (tx) => {
    const pfade = liste.map((o) => o.pfad);
    const hier = and(eq(mailboxFolders.quelleId, quelleId), heldBy(quelleId, inhaber));
    const verschwunden = await tx
      .delete(mailboxFolders)
      .where(and(hier, notInArray(mailboxFolders.ordner, pfade)))
      .returning({ ordner: mailboxFolders.ordner });
    for (const { ordner } of verschwunden) await dropMissing(tx, { quelleId, ordner });
    await tx
      .insert(mailboxFolders)
      .values(liste.map((o) => ({ quelleId, ordner: o.pfad, ausgenommen: o.ausgenommen })))
      .onConflictDoUpdate({
        target: [mailboxFolders.quelleId, mailboxFolders.ordnerHash],
        set: { ausgenommen: sql`excluded.ausgenommen` },
        setWhere: sql`${mailboxFolders.ausgenommen} <> excluded.ausgenommen`,
      });
    const zeilen = await tx.select().from(mailboxFolders).where(eq(mailboxFolders.quelleId, quelleId));
    return new Map(zeilen.map((z) => [z.ordner, z]));
  });
}

/**
 * Holt alle Ordner nacheinander. Ein Fehler in einem hält die übrigen nicht auf; er steht am Ordner, und der Lauf endet
 * mit einer Meldung ohne dessen Namen, denn die kommt ins Audit-Log. Verschwindet ein Ordner währenddessen (gelöscht,
 * umbenannt), ist das kein Fehler
 */
export async function fetchAllFolders(
  { db, q, inhaber, geheimnisse }: { db: Datenbank; q: SourceRow; inhaber: string; geheimnisse: string[] },
  postfach: Postfach,
  aufnehmen: FolderSteps["aufnehmen"],
) {
  const { alleOrdner } = postfach;
  if (!alleOrdner) throw new Error("Das Postfach nennt keine Ordner");
  const liste = await alleOrdner.auflisten();
  // Ohne Posteingang ist die Liste unvollständig: lieber ein Fehler als ein verlorener Stand
  if (!liste.some((o) => o.pfad.toUpperCase() === "INBOX")) throw new Error("Die Ordnerliste ist unvollständig");
  const staende = await saveFolderList(db, q.id, inhaber, liste);
  const andere = await foldersOfOtherSources(db, q);
  const wahl = liste.filter((o) => !o.ausgenommen && !andere.has(o.pfad)).map((o) => o.pfad);
  const setzen = (
    ordner: string,
    felder: Partial<typeof mailboxFolders.$inferInsert>,
    mit?: (tx: Tx) => Promise<unknown>,
  ) =>
    db.transaction(async (tx) => {
      const [da] = await tx
        .update(mailboxFolders)
        .set(felder)
        .where(and(eq(mailboxFolders.quelleId, q.id), eq(mailboxFolders.ordner, ordner), heldBy(q.id, inhaber)))
        .returning({ ordner: mailboxFolders.ordner });
      if (da) await mit?.(tx);
    });
  // Ein Ordner ohne Fehler, aus dem schon etwas kam: Dann gibt der Server grundsätzlich Mails heraus
  const nochNie = !q.letzterErfolg && ![...staende.values()].some((s) => s.letzteUid > 0 && !s.fehler);

  const fehler = new Map<string, unknown>();
  for (const pfad of wahl) {
    const stand = staende.get(pfad) ?? { uidValidity: null, letzteUid: 0, fehler: null };
    try {
      const { uidValidity } = await alleOrdner.oeffnen(pfad);
      const ort = { quelleId: q.id, ordner: pfad, uidValidity };
      await fetchFolder(
        { db, postfach, ort, aufnehmen, speichern: (s, mit) => setzen(pfad, s, mit) },
        { ...stand, nochNie },
      );
      if (stand.fehler) await setzen(pfad, { fehler: null });
    } catch (err) {
      // Verschwunden oder deaktiviert: Dann ist der ganze Abruf zu Ende
      if (err instanceof CompanyAccessError || err instanceof MailboxInactiveError) throw err;
      fehler.set(pfad, err);
    }
  }
  if (!fehler.size) return;
  const noch = [...fehler.values()].some((err) => fehlerGrund(err) === "ordner")
    ? new Set((await alleOrdner.auflisten()).map((o) => o.pfad))
    : null;
  const echte = [...fehler].filter(([pfad, err]) => fehlerGrund(err) !== "ordner" || noch?.has(pfad));
  const meldungen = echte.map(([pfad, err]) => ({ pfad, text: abrufFehler(err, geheimnisse) }));
  for (const { pfad, text } of meldungen) await setzen(pfad, { fehler: text });
  const [erste] = meldungen;
  if (erste) throw new Error(`${meldungen.length} von ${wahl.length} Ordnern nicht abgerufen. ${erste.text}`);
}

/** Ordner einer Quelle mit allen Ordnern, für den Inhaber; null, wenn es keine solche Quelle ist */
export async function listFetchedFolders(db: Datenbank, quelleId: string): Promise<FetchedFolder[] | null> {
  const [q] = await db
    .select()
    .from(quellen)
    .where(and(eq(quellen.id, quelleId), eq(quellen.alleOrdner, true)));
  if (!q) return null;
  const andere = await foldersOfOtherSources(db, q);
  const zeilen = await db
    .select()
    .from(mailboxFolders)
    .where(eq(mailboxFolders.quelleId, quelleId))
    .orderBy(sql`${mailboxFolders.ordner} <> 'INBOX'`, sql`lower(${mailboxFolders.ordner})`);
  return zeilen.map((z) => {
    const stand = z.ausgenommen ? "ausgenommen" : andere.has(z.ordner) ? "eigene_quelle" : "abgerufen";
    // Ein alter Fehler gilt nicht mehr, wenn diese Quelle den Ordner nicht mehr abruft
    return { ordner: z.ordner, stand, fehler: stand === "abgerufen" ? z.fehler : null };
  });
}
