import type { Oeffnen } from "./abruf.ts";
import { papierkorbName } from "./papierkorb.ts";

/*
 * Nachgebauter IMAP-Server für Tests der Aktionen nach dem Abholen: je Benutzer ein Konto mit Ordnern, je Ordner
 * UIDVALIDITY, Mails mit UID und Flaggen. Verhält sich wie RFC 3501 dort, wo Belegt sich darauf verlässt: UIDs steigen,
 * ein Verschieben gibt der Mail im Ziel eine neue UID, nach dem Löschen gibt es die UID nicht mehr.
 */

interface MockMessage {
  raw: Uint8Array;
  flags: Set<string>;
}
interface MockFolder {
  uidValidity: number;
  nextUid: number;
  messages: Map<number, MockMessage>;
}
export interface MockMailboxAccount {
  folders: Map<string, MockFolder>;
  /** Jede schreibende Aktion, in der Reihenfolge */
  writes: string[];
  /** Öffnen zum Schreiben schlägt so oft fehl (Verbindung bricht ab) */
  writeFailures: number;
  /** Die nächste Aktion schlägt fehl, nachdem der Server sie ausgeführt hat (Verbindung bricht danach ab) */
  disconnectAfterAction: boolean;
}

export const rawEmail = (n: number, label = "imap") =>
  new TextEncoder().encode(
    [
      "From: kunde@kunde.de",
      "To: anna@example.org",
      `Subject: ${label} ${n}`,
      `Message-ID: <${label}-${n}@kunde.de>`,
      "",
      `Text ${n}`,
    ].join("\r\n"),
  );

export function createTestMailboxes() {
  const accounts = new Map<string, MockMailboxAccount>();
  const createFolder = (uidValidity = 1): MockFolder => ({ uidValidity, nextUid: 1, messages: new Map() });
  const getAccount = (username: string) => {
    let k = accounts.get(username);
    if (!k) {
      k = {
        folders: new Map([["INBOX", createFolder()]]),
        writes: [],
        writeFailures: 0,
        disconnectAfterAction: false,
      };
      accounts.set(username, k);
    }
    return k;
  };
  /** Legt eine Mail in einen Ordner und gibt ihre UID zurück */
  const deliver = (username: string, raw: Uint8Array, folder = "INBOX") => {
    const o = getAccount(username).folders.get(folder)!;
    const uid = o.nextUid++;
    o.messages.set(uid, { raw: raw, flags: new Set() });
    return uid;
  };
  /** Nummeriert einen Ordner neu (neue UIDVALIDITY), die Mails bleiben in ihrer Reihenfolge */
  const renumber = (username: string, folder = "INBOX") => {
    const previous = getAccount(username).folders.get(folder)!;
    const updated = createFolder(previous.uidValidity + 1);
    for (const m of previous.messages.values()) updated.messages.set(updated.nextUid++, m);
    getAccount(username).folders.set(folder, updated);
  };

  const openMailbox: Oeffnen = async (connection) => {
    const k = getAccount(connection.benutzer);
    if (connection.schreiben && k.writeFailures > 0) {
      k.writeFailures--;
      throw new Error("Verbindung abgebrochen");
    }
    const o = k.folders.get(connection.ordner);
    if (!o) throw new Error(`Ordner ${connection.ordner} gibt es nicht`);
    const mail = (uid: number) => {
      const m = o.messages.get(uid);
      if (!m) throw new Error(`UID ${uid} gibt es nicht`);
      return m;
    };
    const recordWrite = async (description: string, perform: () => void) => {
      perform();
      k.writes.push(description);
      if (k.disconnectAfterAction) {
        k.disconnectAfterAction = false;
        throw new Error("Verbindung abgebrochen");
      }
    };
    return {
      uidValidity: o.uidValidity,
      async *neue(afterUid) {
        for (const [uid, m] of [...o.messages].sort(([a], [b]) => a - b)) if (uid > afterUid) yield { uid, roh: m.raw };
      },
      async ordner() {
        return [...k.folders.keys()].map((name) => ({ id: name, pfad: name, papierkorb: papierkorbName(name) }));
      },
      async schliessen() {},
      ...(connection.schreiben
        ? {
            bearbeiten: {
              gibtEs: async (uid) => o.messages.has(uid),
              roh: async (uid) => o.messages.get(uid)?.raw ?? null,
              flagge: (uid, flagge) => recordWrite(`flagge ${uid} ${flagge}`, () => mail(uid).flags.add(flagge)),
              verschieben: (uid, target) =>
                recordWrite(`verschieben ${uid} ${target}`, () => {
                  const z = k.folders.get(target);
                  if (!z) throw new Error(`Ordner ${target} gibt es nicht`);
                  z.messages.set(z.nextUid++, mail(uid));
                  o.messages.delete(uid);
                }),
              loeschen: (uid) =>
                recordWrite(`loeschen ${uid}`, () => {
                  mail(uid);
                  o.messages.delete(uid);
                }),
            },
          }
        : {}),
    };
  };
  return { getAccount, deliver, renumber, openMailbox, createFolder };
}
