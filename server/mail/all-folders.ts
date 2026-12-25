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

/** Ob nach diesem Fehler die Verbindung weg ist; der nächste Ordner braucht dann eine neue */
const isConnectionLost = (err: unknown) => ["server", "zeit"].includes(fehlerGrund(err));

/** So viele Ordner hintereinander dürfen die Verbindung kosten: Ein verstummter Server braucht je Ordner bis zu einer Minute */
const MAX_LOST = 2;
/** Steht an Ordnern, zu denen der Abruf nicht mehr kam; der nächste holt sie vor denen, an denen er abbrach */
const NOT_TRIED =
  "Nicht abgerufen, weil die Verbindung vorher abbrach; beim nächsten Abruf kommt dieser Ordner früher dran";

/** Reihenfolge des Abrufs: ohne Fehler, dann nicht versuchte, zuletzt die mit Fehler; sonst wie in der Liste */
const byTurn = (fehlerAn: (pfad: string) => string | null) => {
  const rank = (fehler: string | null) => (fehler === null ? 0 : fehler === NOT_TRIED ? 1 : 2);
  return (a: string, b: string) => rank(fehlerAn(a)) - rank(fehlerAn(b));
};

/**
 * Welche der nicht versuchten Ordner beim nächsten Mal vor denen mit Fehler drankommen: die, die noch warten. Wartet
 * keiner mehr, waren alle einmal dran, und eine neue Runde beginnt
 */
const nextInTurn = (untried: string[], fehlerAn: (pfad: string) => string | null) => {
  const waiting = untried.filter((pfad) => [null, NOT_TRIED].includes(fehlerAn(pfad)));
  return waiting.length ? waiting : untried;
};

/**
 * Führt fetch für jeden Ordner aus und gibt die Fehler zurück. Reißt die Verbindung ab, bekommt der nächste Ordner eine
 * neue: Sonst käme hinter einem Ordner, der sie jedes Mal beendet, keiner mehr dran. Kommt keine zustande oder reißt sie
 * MAX_LOST-mal ab, ohne dass dazwischen ein Ordner gelang, ist Schluss; der Rest steht in untried. alive: die Verbindung
 * am Ende, null, wenn sie weg ist
 */
async function eachFolder(
  folders: string[],
  first: Postfach,
  reopen: () => Promise<Postfach>,
  fetch: (postfach: Postfach, pfad: string) => Promise<void>,
): Promise<{ fehler: Map<string, unknown>; untried: string[]; alive: Postfach | null; close: () => Promise<void> }> {
  const fehler = new Map<string, unknown>();
  const lauf = { postfach: first as Postfach | null, lost: 0 };
  // Die erste Verbindung schließt der Aufrufer
  const close = async () => {
    if (lauf.postfach !== first) await lauf.postfach?.schliessen().catch(() => {});
  };
  for (const [i, pfad] of folders.entries()) {
    lauf.postfach ??= lauf.lost < MAX_LOST ? await reopen().catch(() => null) : null;
    if (!lauf.postfach) return { fehler, untried: folders.slice(i), alive: null, close };
    try {
      await fetch(lauf.postfach, pfad);
      lauf.lost = 0;
    } catch (err) {
      // Verschwunden oder deaktiviert: Dann ist der ganze Abruf zu Ende
      const ended = err instanceof CompanyAccessError || err instanceof MailboxInactiveError;
      if (ended || isConnectionLost(err)) {
        await close();
        lauf.postfach = null;
        lauf.lost++;
      }
      if (ended) throw err;
      fehler.set(pfad, err);
    }
  }
  return { fehler, untried: [], alive: lauf.postfach, close };
}

/**
 * Holt alle Ordner nacheinander. Ein Fehler in einem hält die übrigen nicht auf; er steht am Ordner, und der Lauf endet
 * mit einer Meldung ohne dessen Namen, denn die kommt ins Audit-Log. Verschwindet ein Ordner währenddessen (gelöscht,
 * umbenannt), ist das kein Fehler
 */
export async function fetchAllFolders(
  {
    db,
    q,
    inhaber,
    geheimnisse,
    reopen,
  }: { db: Datenbank; q: SourceRow; inhaber: string; geheimnisse: string[]; reopen: () => Promise<Postfach> },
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
  const fehlerAn = (pfad: string) => staende.get(pfad)?.fehler ?? null;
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
  const lauf = { mailAngekommen: q.mailAngekommen };

  const reihe = wahl.toSorted(byTurn(fehlerAn));
  const { fehler, untried, alive, close } = await eachFolder(reihe, postfach, reopen, async (verbindung, pfad) => {
    const stand = staende.get(pfad) ?? { uidValidity: null, letzteUid: 0, fehler: null };
    const { uidValidity } = await verbindung.alleOrdner!.oeffnen(pfad);
    const ort = { quelleId: q.id, ordner: pfad, uidValidity };
    const speichern: FolderSteps["speichern"] = (s, mit) => setzen(pfad, s, mit);
    const abruf = { db, postfach: verbindung, ort, aufnehmen, speichern };
    if (await fetchFolder(abruf, { ...stand, ...lauf })) lauf.mailAngekommen = true;
    if (stand.fehler) await setzen(pfad, { fehler: null });
  });
  // Ohne Verbindung lässt sich nicht nachsehen, ob ein Ordner verschwunden ist; dann bleibt sein Fehler stehen
  const noch = [...fehler.values()].some((err) => fehlerGrund(err) === "ordner")
    ? await alive?.alleOrdner?.auflisten().then(
        (o) => new Set(o.map((x) => x.pfad)),
        () => null,
      )
    : null;
  await close();
  if (!fehler.size) return;
  const echte = [...fehler].filter(([pfad, err]) => fehlerGrund(err) !== "ordner" || !noch || noch.has(pfad));
  const meldungen = echte.map(([pfad, err]) => ({ pfad, text: abrufFehler(err, geheimnisse) }));
  for (const { pfad, text } of meldungen) await setzen(pfad, { fehler: text });
  for (const pfad of nextInTurn(untried, fehlerAn)) await setzen(pfad, { fehler: NOT_TRIED });
  const [erste] = meldungen;
  if (erste)
    throw new Error(`${meldungen.length + untried.length} von ${wahl.length} Ordnern nicht abgerufen. ${erste.text}`);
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
