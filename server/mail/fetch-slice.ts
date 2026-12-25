/*
 * Ein Abruf läuft je Postfach nur einige Minuten am Stück, dann kommen die übrigen dran, und der nächste macht genau dort
 * weiter: Der erste Abruf eines großen Postfachs dauert sonst Tage, in denen anderswo gelöschte Mails verloren gingen.
 */

const SLICE_MS = 5 * 60_000;

/** Die Zeit ist um; kein Fehler. Der Stand steht nach der letzten aufgenommenen Mail */
export class SliceEndError extends Error {}

/** Ob die Zeit dieses Abschnitts um ist */
export function startSlice(ms = SLICE_MS): () => boolean {
  const ende = Date.now() + ms;
  return () => Date.now() >= ende;
}
