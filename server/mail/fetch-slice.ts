/*
 * Ein Abruf läuft je Postfach nur einige Minuten am Stück, dann kommen die übrigen dran, und der nächste macht genau dort
 * weiter: Der erste Abruf eines großen Postfachs dauert sonst Tage, in denen anderswo gelöschte Mails verloren gingen.
 */

const SLICE_MS = 5 * 60_000;

/** Die Zeit ist um; kein Fehler. Der Stand steht nach der letzten aufgenommenen Mail */
export class SliceEndError extends Error {}

export interface Slice {
  /** Ob die Zeit dieses Abschnitts um ist */
  zeitUm: () => boolean;
  /**
   * Der Server hat einen Ordner neu nummeriert: diesen Abruf ohne Abschnitte zu Ende bringen. Manche Server tun das bei
   * jeder Sitzung (RFC 3501, UIDNOTSTICKY); dort finge sonst jeder Abschnitt von vorn an und käme nie weiter
   */
  neuNummeriert: () => void;
}

export function startSlice(ms = SLICE_MS): Slice {
  const lauf = { ende: Date.now() + ms };
  return {
    zeitUm: () => Date.now() >= lauf.ende,
    neuNummeriert: () => {
      lauf.ende = Number.POSITIVE_INFINITY;
    },
  };
}
