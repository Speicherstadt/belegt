/*
 * Der Leser für PDFs arbeitet einen Auftrag nach dem anderen ab, für alle zusammen, in der Reihenfolge der Ankunft.
 * Schickte eine Person alle ihre Aufträge sofort dorthin, stünden sie alle vor dem Auftrag der nächsten Person, und
 * jeder, der an die Zeitgrenze stößt, hielte sie 20 Sekunden länger auf. Deshalb hat jede Person ihre eigene Reihe:
 * Ihre Aufträge gehen einer nach dem anderen an den Leser, vor dem Auftrag einer anderen Person steht höchstens einer.
 */

/** Reihen je Person mit höchstens max Aufträgen, die zugleich laufen oder warten */
export function createUserQueues(max: number) {
  const pending = new Map<string, number>();
  /** Je Person das Ende ihres zuletzt eingereihten Auftrags */
  const tails = new Map<string, Promise<void>>();
  return {
    /** Führt arbeit aus, sobald die Aufträge der Person davor fertig sind; null, wenn sie schon max offen hat */
    enqueue<T>(user: string, work: () => Promise<T>): Promise<T> | null {
      const previous = pending.get(user) ?? 0;
      if (previous >= max) return null;
      pending.set(user, previous + 1);
      const job = (tails.get(user) ?? Promise.resolve()).then(work);
      // Ein Fehler dieses Auftrags hält die Reihe nicht an
      const tail = job.then(
        () => undefined,
        () => undefined,
      );
      tails.set(user, tail);
      void tail.then(() => {
        const remaining = (pending.get(user) ?? 1) - 1;
        if (remaining > 0) pending.set(user, remaining);
        else {
          pending.delete(user);
          tails.delete(user);
        }
      });
      return job;
    },
  };
}
