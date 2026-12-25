import type { Postfach } from "./abruf.ts";

/** roh null: Die Mail fehlt noch; mit weg gibt es sie nicht mehr */
export type NewMail = { uid: number; roh: Uint8Array } | { uid: number; roh: null; weg?: boolean };

/** Bis wohin ein Ordner abgeholt ist; UIDs gelten nur zusammen mit UIDVALIDITY (RFC 3501, 2.3.1.1) */
export interface FolderState {
  uidValidity: number | null;
  letzteUid: number;
  /** Bis letzteUid übersprungen und noch zu holen: Der Server lieferte sie ohne Inhalt oder eine größere vorher */
  fehlendeUids: number[];
}

export interface FolderSteps {
  aufnehmen: (roh: Uint8Array, adresse: { folder: string; uidValidity: number; uid: number }) => Promise<void>;
  speichern: (stand: FolderState) => Promise<unknown>;
  /** Die gemerkten UIDs gelten nicht mehr (fetch-slice.ts) */
  neuNummeriert: () => void;
}

/** So viele fehlende merkt sich Belegt je Ordner. Sind es mehr, liegt es am Server, und der Abruf hält dort an */
const MAX_MISSING = 100;

/**
 * Holt die neuen Mails des gerade geöffneten Ordners. Der Stand steht nach jeder Mail fest, damit ein Abbruch nichts
 * doppelt holt und nichts auslässt; was noch fehlt, steht darin, bevor letzteUid darüber hinausgeht. Hat der Server den
 * Ordner neu nummeriert, beginnt er von vorn
 */
export async function fetchFolder(
  neue: Postfach["neue"],
  folder: string,
  uidValidity: number,
  stand: FolderState,
  { aufnehmen, speichern, neuNummeriert }: FolderSteps,
) {
  const bekannt = stand.uidValidity === uidValidity;
  if (!bekannt && stand.uidValidity !== null) neuNummeriert();
  if (!bekannt) await speichern({ uidValidity, letzteUid: 0, fehlendeUids: [] });
  const fehlend = new Set(bekannt ? stand.fehlendeUids : []);
  const neu = { letzteUid: bekannt ? stand.letzteUid : 0 };
  for await (const mail of neue(neu.letzteUid, [...fehlend])) {
    const { uid } = mail;
    if (mail.roh === null && !mail.weg) {
      if (fehlend.has(uid)) continue;
      if (fehlend.size >= MAX_MISSING)
        throw new Error("Der Server liefert viele Mails ohne Inhalt; der nächste Abruf versucht es wieder");
      fehlend.add(uid);
    } else {
      if (mail.roh) await aufnehmen(mail.roh, { folder, uidValidity, uid });
      fehlend.delete(uid);
    }
    neu.letzteUid = Math.max(neu.letzteUid, uid);
    await speichern({ uidValidity, letzteUid: neu.letzteUid, fehlendeUids: [...fehlend] });
  }
}
