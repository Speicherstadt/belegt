import type { Postfach } from "./abruf.ts";

/** Bis wohin ein Ordner abgeholt ist; UIDs gelten nur zusammen mit UIDVALIDITY (RFC 3501, 2.3.1.1) */
export interface FolderState {
  uidValidity: number | null;
  letzteUid: number;
}

export interface FolderSteps {
  aufnehmen: (roh: Uint8Array, adresse: { folder: string; uidValidity: number; uid: number }) => Promise<void>;
  speichern: (stand: { uidValidity: number; letzteUid: number }) => Promise<unknown>;
  /** Die gemerkten UIDs gelten nicht mehr (fetch-slice.ts) */
  neuNummeriert: () => void;
}

/**
 * Holt die neuen Mails des gerade geöffneten Ordners. Der Stand steht nach jeder Mail fest, damit ein Abbruch nichts
 * doppelt holt und nichts auslässt. Hat der Server den Ordner neu nummeriert, beginnt er von vorn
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
  if (!bekannt) await speichern({ uidValidity, letzteUid: 0 });
  const neu = { uidValidity, letzteUid: bekannt ? stand.letzteUid : 0 };
  for await (const { uid, roh } of neue(neu.letzteUid)) {
    await aufnehmen(roh, { folder, uidValidity, uid });
    neu.letzteUid = Math.max(neu.letzteUid, uid);
    await speichern(neu);
  }
}
