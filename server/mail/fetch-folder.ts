import type { Tx } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import type { Postfach } from "./abruf.ts";
import {
  countFailure,
  dropMissing,
  type FolderPlace,
  forgetMissing,
  pendingMissing,
  recordMissing,
} from "./missing-imap.ts";

/** Bis wohin ein Ordner abgeholt ist; UIDs gelten nur zusammen mit UIDVALIDITY (RFC 3501, 2.3.1.1) */
export interface FolderState {
  uidValidity: number | null;
  letzteUid: number;
}

export interface FolderSteps {
  aufnehmen: (roh: Uint8Array, adresse: { folder: string; uidValidity: number; uid: number }) => Promise<void>;
  /** Schreibt den Stand und in derselben Transaktion mit; beides nur, wenn dieser Lauf das Postfach noch hält */
  speichern: (stand: { uidValidity: number; letzteUid: number }, mit: (tx: Tx) => Promise<unknown>) => Promise<unknown>;
}

export interface FolderHistory {
  /** Fehler des vorigen Abrufs */
  fehler: string | null;
  /** Aus dem Postfach kam noch nie etwas an */
  nochNie: boolean;
}

export const NOTHING_ARRIVES = "Der Server gibt gerade keine Mails heraus; der nächste Abruf versucht es wieder";
/** Gibt der Server so viele nacheinander nicht her, liegt es nicht an einzelnen Mails */
const MAX_FAILURES_IN_A_ROW = 10;

export interface Fetching extends FolderSteps {
  db: Datenbank;
  postfach: Postfach;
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
  const mails = postfach.neue(seit, (uids) => {
    lauf.erwartet = uids.toSorted((a, b) => a - b);
  });
  for await (const { uid, roh } of mails) {
    await aufnehmen(roh, { folder, uidValidity, uid });
    lauf.angekommen++;
    if (uid > lauf.letzteUid) await vorruecken(uid, uid);
    else await forgetMissing(db, ort, uid);
  }
  // Ohne Inhalt geliefert, abgelehnt oder inzwischen verschwunden
  const letzte = lauf.erwartet.at(-1) ?? 0;
  if (letzte > lauf.letzteUid) await vorruecken(letzte);
  return { neue: lauf.erwartet.length, angekommen: lauf.angekommen };
}

/** Versucht die fehlenden einzeln noch einmal */
async function retryMissing({ db, postfach, ort, aufnehmen }: Fetching) {
  const lauf = { angekommen: 0, inFolge: 0, neueInFolge: 0 };
  for (const { uid, versuche } of await pendingMissing(db, ort)) {
    const mail = await postfach.einzeln(uid);
    if (mail === null) {
      await countFailure(db, ort, uid);
      if (versuche === 0) lauf.neueInFolge++;
      if (++lauf.inFolge >= MAX_FAILURES_IN_A_ROW) break;
      continue;
    }
    if (mail !== "weg") {
      await aufnehmen(mail, { folder: ort.ordner, uidValidity: ort.uidValidity, uid });
      lauf.angekommen++;
      lauf.inFolge = lauf.neueInFolge = 0;
    }
    await forgetMissing(db, ort, uid);
  }
  return lauf;
}

/**
 * Holt die neuen Mails des gerade geöffneten Ordners, dann die fehlenden. Hat der Server den Ordner neu nummeriert,
 * beginnt er von vorn. Einzelne fehlende stehen nur als Zahl am Postfach (missing-mails.ts); wirft, wenn gar nichts ankommt
 */
export async function fetchFolder(abruf: Fetching, stand: FolderState & FolderHistory) {
  const { ort, speichern } = abruf;
  const bekannt = stand.uidValidity === ort.uidValidity;
  if (!bekannt) await speichern({ uidValidity: ort.uidValidity, letzteUid: 0 }, (tx) => dropMissing(tx, ort));
  const { neue, angekommen } = await fetchNew(abruf, bekannt ? stand.letzteUid : 0);
  const fehlende = await retryMissing(abruf);
  const vieleInFolge = fehlende.inFolge >= MAX_FAILURES_IN_A_ROW;
  // Hält die Störung an, bleibt es ein Fehler, auch wenn inzwischen jede einmal versucht ist
  const dauertAn = vieleInFolge && stand.fehler === NOTHING_ARRIVES;
  const nichts = !angekommen && !fehlende.angekommen && fehlende.inFolge > 0;
  if (fehlende.neueInFolge >= MAX_FAILURES_IN_A_ROW || (nichts && (neue > 0 || stand.nochNie || dauertAn)))
    throw new Error(NOTHING_ARRIVES);
}
