import { mailFolders } from "./mail-folders.ts";
import type { ImapStore } from "./mailbox-store.ts";
import type { OpenImapMailbox } from "./polling.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/*
 * Nachgebauter IMAP-Server für Tests der Aktionen nach dem Abholen: je Benutzer ein MockMailboxAccount mit Ordnern, je Ordner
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
  /** Schreibt eine abgelegte Mail um, wie Exchange es darf */
  umschreiben?: (roh: Uint8Array) => Uint8Array;
  /** Präfix, unter dem der Server persönliche Ordner führt */
  praefix?: string;
  /** Lehnt das Ablegen einer Mail ab */
  ablegenFehler?: Error;
  /** Gibt der Server gerade nicht heraus */
  gesperrt: Set<Uint8Array>;
  /** Dieser Ordner lässt sich nicht öffnen, mit diesem Fehler */
  ordnerFehler: Map<string, Error>;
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

const createFolder = (uidValidity = 1): MockFolder => ({ uidValidity, nextUid: 1, messages: new Map() });

/** Die Ordner eines Kontos, einmal wie imapflow.ts sie für die Wahl des Zielordners nennt, einmal für „alle Ordner“ */
const zielordner = (k: MockMailboxAccount) =>
  [...k.folders.keys()].map((name) => ({
    id: name,
    pfad: name,
    papierkorb: isTrashFolderName(name),
    ...(/^(Sent|Gesendet)/.test(name) ? { gesendet: true as const } : {}),
  }));
const alleMailordner = (k: MockMailboxAccount) =>
  mailFolders(
    [...k.folders.keys()].map((path) => {
      const parent = path.split("/");
      return { path, name: parent.pop()!, parent, flags: new Set<string>() };
    }),
  );

/** Ablegen einer Mail (mailbox-store.ts): sucht nur nach Message-ID oder Größe, wie IMAP SEARCH */
function testAblage(
  k: MockMailboxAccount,
  createFolder: () => MockFolder,
  recordWrite: (beschreibung: string, tun: () => void) => Promise<void>,
): ImapStore {
  let offen: MockFolder | null = null;
  return {
    async ensureFolder(name) {
      const pfad = `${k.praefix ?? ""}${name}`;
      if (!k.folders.has(pfad)) k.folders.set(pfad, createFolder());
      return pfad;
    },
    async open(pfad) {
      offen = k.folders.get(pfad)!;
      return { uidValidity: offen.uidValidity };
    },
    async find({ messageId, size }) {
      return [...offen!.messages]
        .filter(([, m]) =>
          messageId ? Buffer.from(m.raw).toString("latin1").includes(messageId) : m.raw.byteLength === size,
        )
        .map(([uid]) => uid);
    },
    async append(roh) {
      if (k.ablegenFehler) throw k.ablegenFehler;
      const uid = offen!.nextUid++;
      const mail = { raw: k.umschreiben?.(roh) ?? roh, flags: new Set(["\\Seen"]) };
      await recordWrite(`ablegen ${uid}`, () => offen!.messages.set(uid, mail));
      return uid;
    },
    load: async (uid) => offen!.messages.get(uid)?.raw ?? null,
  };
}

const einzeln = (k: MockMailboxAccount, roh?: Uint8Array) => (!roh ? "weg" : k.gesperrt.has(roh) ? null : roh);

export function createTestMailboxes() {
  const accounts = new Map<string, MockMailboxAccount>();
  const getAccount = (username: string) => {
    let k = accounts.get(username);
    if (!k) {
      k = {
        folders: new Map([["INBOX", createFolder()]]),
        writes: [],
        writeFailures: 0,
        disconnectAfterAction: false,
        gesperrt: new Set(),
        ordnerFehler: new Map(),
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

  const openMailbox: OpenImapMailbox = async (zugang) => {
    const k = getAccount(zugang.username);
    if (zugang.writable && k.writeFailures > 0) {
      k.writeFailures--;
      throw new Error("Verbindung abgebrochen");
    }
    const holen = (pfad: string) => {
      const fehler = k.ordnerFehler.get(pfad);
      if (fehler) throw fehler;
      const ordner = k.folders.get(pfad);
      if (!ordner) throw Object.assign(new Error("Command failed"), { serverResponseCode: "NONEXISTENT" });
      return ordner;
    };
    let o = holen(zugang.folder);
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
      praefix: k.praefix,
      async *messagesAfter(seit, ankuendigen) {
        const da = [...o.messages].filter(([uid]) => uid > seit).sort(([a], [b]) => a - b);
        ankuendigen?.(da.map(([uid]) => uid));
        for (const [uid, m] of da) if (!k.gesperrt.has(m.raw)) yield { uid, raw: m.raw };
      },
      einzeln: async (uid) => einzeln(k, o.messages.get(uid)?.raw),
      vorhandene: async (bis) => [...o.messages.keys()].filter((uid) => uid <= bis),
      folder: async () => zielordner(k),
      alleOrdner: {
        auflisten: async () => alleMailordner(k),
        async oeffnen(pfad) {
          o = holen(pfad);
          return { uidValidity: o.uidValidity };
        },
      },
      async close() {},
      ...(zugang.writable
        ? {
            editor: {
              gibtEs: async (uid) => o.messages.has(uid),
              roh: async (uid) => o.messages.get(uid)?.raw ?? null,
              flagge: (uid, flagge) => recordWrite(`flagge ${uid} ${flagge}`, () => mail(uid).flags.add(flagge)),
              verschieben: (uid, ziel) =>
                recordWrite(`verschieben ${uid} ${ziel}`, () => {
                  const z = k.folders.get(ziel);
                  if (!z) throw new Error(`Ordner ${ziel} gibt es nicht`);
                  z.messages.set(z.nextUid++, mail(uid));
                  o.messages.delete(uid);
                }),
              loeschen: (uid) =>
                recordWrite(`loeschen ${uid}`, () => {
                  mail(uid);
                  o.messages.delete(uid);
                }),
            },
            ablage: testAblage(k, createFolder, recordWrite),
          }
        : {}),
    };
  };
  return { getAccount, deliver, renumber, openMailbox, createFolder };
}
