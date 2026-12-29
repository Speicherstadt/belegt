import type { Transaction } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import {
  countFailure,
  dropMissing,
  type FolderPlace,
  forgetMissing,
  pendingMissing,
  recordMissing,
} from "./missing-imap.ts";
import type { OpenMailbox } from "./polling.ts";

/** Bis wohin ein Ordner abgeholt ist; UIDs gelten nur zusammen mit UIDVALIDITY (RFC 3501, 2.3.1.1) */
export interface FolderState {
  uidValidity: number | null;
  letzteUid: number;
}

export interface FolderSteps {
  aufnehmen: (roh: Uint8Array, adresse: { folder: string; uidValidity: number; uid: number }) => Promise<void>;
  /** Schreibt den Stand und in derselben Transaktion mit; beides nur, wenn dieser Lauf das Postfach noch hält */
  speichern: (
    stand: { uidValidity: number; letzteUid: number },
    mit: (tx: Transaction) => Promise<unknown>,
  ) => Promise<unknown>;
}

export const NOTHING_ARRIVES = "Der Server gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder";
/** Gibt der Server so viele nacheinander nicht her, liegt es nicht an einzelnen Mails */
const MAX_FAILURES_IN_A_ROW = 10;
/** Auch unter den alten kann eine sein, die der Server nicht mehr hergibt */
const MAX_PROBES = 3;

export interface Fetching extends FolderSteps {
  db: Database;
  postfach: OpenMailbox;
  ort: FolderPlace;
}

/**
 * Holt die neuen Mails. Der Stand steht nach jeder fest, damit ein Abbruch nichts doppelt holt; was bis dahin nicht ankam,
 * ist in derselben Transaktion als fehlend eingetragen, denn RFC 3501 verlangt keine Reihenfolge
 */
async function fetchNew({ db, postfach, ort, aufnehmen, speichern }: Fetching, seit: number) {
  const { ordner: folder, uidValidity } = ort;
  /** Was der Server angekündigt hat, aufsteigend; vor stelle ist alles angekommen oder eingetragen */
  const lauf = { erwartet: [] as number[], stelle: 0, letzteUid: seit, angekommen: 0 };
  const vorruecken = async (bis: number, angekommen?: number) => {
    const von = lauf.stelle;
    while ((lauf.erwartet[lauf.stelle] ?? Number.POSITIVE_INFINITY) <= bis) lauf.stelle++;
    const fehlend = lauf.erwartet.slice(von, lauf.stelle).filter((uid) => uid !== angekommen);
    lauf.letzteUid = bis;
    await speichern({ uidValidity, letzteUid: bis }, (tx) => recordMissing(tx, ort, fehlend));
  };
  const mails = postfach.messagesAfter(seit, (uids) => {
    lauf.erwartet = uids.toSorted((a, b) => a - b);
  });
  for await (const { uid, raw: roh } of mails) {
    await aufnehmen(roh, { folder, uidValidity, uid });
    lauf.angekommen++;
    if (uid > lauf.letzteUid) await vorruecken(uid, uid);
    else await forgetMissing(db, ort, uid);
  }
  // Ohne Inhalt geliefert, abgelehnt oder inzwischen verschwunden
  const letzte = lauf.erwartet.at(-1) ?? 0;
  if (letzte > lauf.letzteUid) await vorruecken(letzte);
  return lauf;
}

/** Versucht die fehlenden einzeln noch einmal */
async function retryMissing({ db, postfach, ort, aufnehmen }: Fetching) {
  const lauf = { angekommen: 0, inFolge: 0 };
  for (const { uid } of await pendingMissing(db, ort)) {
    const mail = await postfach.einzeln(uid).catch(async (err) => {
      // Beendet eine Mail jedes Mal die Verbindung, kommen beim nächsten Abruf erst die übrigen dran; Drosselung liegt nie an ihr
      if (err?.code !== "ETHROTTLE") await countFailure(db, ort, uid);
      throw err;
    });
    if (mail === null) {
      await countFailure(db, ort, uid);
      if (++lauf.inFolge >= MAX_FAILURES_IN_A_ROW) break;
      continue;
    }
    if (mail !== "weg") {
      await aufnehmen(mail, { folder: ort.ordner, uidValidity: ort.uidValidity, uid });
      lauf.angekommen++;
      lauf.inFolge = 0;
    }
    await forgetMissing(db, ort, uid);
  }
  return lauf;
}

/**
 * Liegt es an einzelnen Mails oder am Server? Fragt nach den jüngsten Mails, die der Ordner bis bis schon hergab. true:
 * Eine kommt, der Server liefert also; false: keine davon; null: Es liegt keine solche mehr im Ordner
 */
async function stillDelivers({ db, postfach, ort }: Fetching, bis: number): Promise<boolean | null> {
  const fehlend = new Set((await pendingMissing(db, ort)).map((m) => m.uid));
  const probe = { abgelehnt: false };
  const liefert = async (uid: number) => {
    const mail = await postfach.einzeln(uid);
    if (mail === null) probe.abgelehnt = true;
    return mail instanceof Uint8Array;
  };
  // Meist genügt die letzte, ohne die Liste
  if (bis && !fehlend.has(bis) && (await liefert(bis))) return true;
  const andere = (await postfach.vorhandene(bis)).filter((uid) => uid !== bis && !fehlend.has(uid));
  for (const uid of andere.sort((a, b) => b - a).slice(0, MAX_PROBES)) if (await liefert(uid)) return true;
  return probe.abgelehnt ? false : null;
}

/**
 * Holt die neuen Mails des gerade geöffneten Ordners, dann die fehlenden. Hat der Server den Ordner neu nummeriert,
 * beginnt er von vorn. Einzelne fehlende stehen nur als Zahl am Postfach (missing-mails.ts); wirft, wenn der Server gerade
 * gar nichts herausgibt. Gibt zurück, ob etwas ankam
 */
export async function fetchFolder(
  abruf: Fetching,
  stand: FolderState & { /** Aus dem Postfach kam schon einmal etwas an */ mailAngekommen: boolean },
): Promise<boolean> {
  const { ort, speichern } = abruf;
  const bekannt = stand.uidValidity === ort.uidValidity;
  if (!bekannt) await speichern({ uidValidity: ort.uidValidity, letzteUid: 0 }, (tx) => dropMissing(tx, ort));
  const neue = await fetchNew(abruf, bekannt ? stand.letzteUid : 0);
  const fehlende = await retryMissing(abruf);
  const angekommen = neue.angekommen + fehlende.angekommen > 0;
  const verdacht = fehlende.inFolge >= MAX_FAILURES_IN_A_ROW || (fehlende.inFolge > 0 && !angekommen);
  if (verdacht && !((await stillDelivers(abruf, neue.letzteUid)) ?? (stand.mailAngekommen || angekommen)))
    throw new Error(NOTHING_ARRIVES);
  return angekommen;
}
