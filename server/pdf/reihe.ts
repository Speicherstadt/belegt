/*
 * Der Leser für PDFs arbeitet einen Auftrag nach dem anderen ab, für alle zusammen, in der Reihenfolge der Ankunft.
 * Schickte eine Person alle ihre Aufträge sofort dorthin, stünden sie alle vor dem Auftrag der nächsten Person, und
 * jeder, der an die Zeitgrenze stößt, hielte sie 20 Sekunden länger auf. Deshalb hat jede Person ihre eigene Reihe:
 * Ihre Aufträge gehen einer nach dem anderen an den Leser, vor dem Auftrag einer anderen Person steht höchstens einer.
 */

/** Reihen je Person mit höchstens max Aufträgen, die zugleich laufen oder warten */
export function reihenJePerson(max: number) {
  const offen = new Map<string, number>();
  /** Je Person das Ende ihres zuletzt eingereihten Auftrags */
  const enden = new Map<string, Promise<void>>();
  return {
    /** Führt arbeit aus, sobald die Aufträge der Person davor fertig sind; null, wenn sie schon max offen hat */
    einreihen<T>(person: string, arbeit: () => Promise<T>): Promise<T> | null {
      const bisher = offen.get(person) ?? 0;
      if (bisher >= max) return null;
      offen.set(person, bisher + 1);
      const dran = (enden.get(person) ?? Promise.resolve()).then(arbeit);
      // Ein Fehler dieses Auftrags hält die Reihe nicht an
      const ende = dran.then(
        () => undefined,
        () => undefined,
      );
      enden.set(person, ende);
      void ende.then(() => {
        const rest = (offen.get(person) ?? 1) - 1;
        if (rest > 0) offen.set(person, rest);
        else {
          offen.delete(person);
          enden.delete(person);
        }
      });
      return dran;
    },
  };
}
