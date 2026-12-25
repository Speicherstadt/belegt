import type { Oeffnen } from "./abruf.ts";
import { mailFolders } from "./mail-folders.ts";
import type { ImapStore } from "./mailbox-store.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/*
 * Nachgebauter IMAP-Server für Tests der Aktionen nach dem Abholen: je Benutzer ein Konto mit Ordnern, je Ordner
 * UIDVALIDITY, Mails mit UID und Flaggen. Verhält sich wie RFC 3501 dort, wo Belegt sich darauf verlässt: UIDs steigen,
 * ein Verschieben gibt der Mail im Ziel eine neue UID, nach dem Löschen gibt es die UID nicht mehr.
 */

interface Mail {
  roh: Uint8Array;
  flaggen: Set<string>;
}
interface Ordner {
  uidValidity: number;
  naechste: number;
  mails: Map<number, Mail>;
}
export interface Konto {
  ordner: Map<string, Ordner>;
  /** Jede schreibende Aktion, in der Reihenfolge */
  aufrufe: string[];
  /** Öffnen zum Schreiben schlägt so oft fehl (Verbindung bricht ab) */
  schreibenFehler: number;
  /** Die nächste Aktion schlägt fehl, nachdem der Server sie ausgeführt hat (Verbindung bricht danach ab) */
  abbruchNachAktion: boolean;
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

export const mailRoh = (n: number, kennung = "imap") =>
  new TextEncoder().encode(
    [
      "From: kunde@kunde.de",
      "To: anna@example.org",
      `Subject: ${kennung} ${n}`,
      `Message-ID: <${kennung}-${n}@kunde.de>`,
      "",
      `Text ${n}`,
    ].join("\r\n"),
  );

const neuerOrdner = (uidValidity = 1): Ordner => ({ uidValidity, naechste: 1, mails: new Map() });

/** Die Ordner eines Kontos, einmal wie imapflow.ts sie für die Wahl des Zielordners nennt, einmal für „alle Ordner“ */
const zielordner = (k: Konto) =>
  [...k.ordner.keys()].map((name) => ({
    id: name,
    pfad: name,
    papierkorb: isTrashFolderName(name),
    ...(/^(Sent|Gesendet)/.test(name) ? { gesendet: true as const } : {}),
  }));
const alleMailordner = (k: Konto) =>
  mailFolders(
    [...k.ordner.keys()].map((path) => {
      const parent = path.split("/");
      return { path, name: parent.pop()!, parent, flags: new Set<string>() };
    }),
  );

/** Ablegen einer Mail (mailbox-store.ts): sucht nur nach Message-ID oder Größe, wie IMAP SEARCH */
function testAblage(
  k: Konto,
  neuerOrdner: () => Ordner,
  schreiben: (beschreibung: string, tun: () => void) => Promise<void>,
): ImapStore {
  let offen: Ordner | null = null;
  return {
    async ensureFolder(name) {
      const pfad = `${k.praefix ?? ""}${name}`;
      if (!k.ordner.has(pfad)) k.ordner.set(pfad, neuerOrdner());
      return pfad;
    },
    async open(pfad) {
      offen = k.ordner.get(pfad)!;
      return { uidValidity: offen.uidValidity };
    },
    async find({ messageId, size }) {
      return [...offen!.mails]
        .filter(([, m]) =>
          messageId ? Buffer.from(m.roh).toString("latin1").includes(messageId) : m.roh.byteLength === size,
        )
        .map(([uid]) => uid);
    },
    async append(roh) {
      if (k.ablegenFehler) throw k.ablegenFehler;
      const uid = offen!.naechste++;
      const mail = { roh: k.umschreiben?.(roh) ?? roh, flaggen: new Set(["\\Seen"]) };
      await schreiben(`ablegen ${uid}`, () => offen!.mails.set(uid, mail));
      return uid;
    },
    load: async (uid) => offen!.mails.get(uid)?.roh ?? null,
  };
}

const einzeln = (k: Konto, roh?: Uint8Array) => (!roh ? "weg" : k.gesperrt.has(roh) ? null : roh);

export function testPostfaecher() {
  const konten = new Map<string, Konto>();
  const konto = (benutzer: string) => {
    let k = konten.get(benutzer);
    if (!k) {
      k = {
        ordner: new Map([["INBOX", neuerOrdner()]]),
        aufrufe: [],
        schreibenFehler: 0,
        abbruchNachAktion: false,
        gesperrt: new Set(),
        ordnerFehler: new Map(),
      };
      konten.set(benutzer, k);
    }
    return k;
  };
  /** Legt eine Mail in einen Ordner und gibt ihre UID zurück */
  const einliefern = (benutzer: string, roh: Uint8Array, ordner = "INBOX") => {
    const o = konto(benutzer).ordner.get(ordner)!;
    const uid = o.naechste++;
    o.mails.set(uid, { roh, flaggen: new Set() });
    return uid;
  };
  /** Nummeriert einen Ordner neu (neue UIDVALIDITY), die Mails bleiben in ihrer Reihenfolge */
  const neuNummerieren = (benutzer: string, ordner = "INBOX") => {
    const alt = konto(benutzer).ordner.get(ordner)!;
    const neu = neuerOrdner(alt.uidValidity + 1);
    for (const m of alt.mails.values()) neu.mails.set(neu.naechste++, m);
    konto(benutzer).ordner.set(ordner, neu);
  };

  const oeffnen: Oeffnen = async (zugang) => {
    const k = konto(zugang.benutzer);
    if (zugang.schreiben && k.schreibenFehler > 0) {
      k.schreibenFehler--;
      throw new Error("Verbindung abgebrochen");
    }
    const holen = (pfad: string) => {
      const fehler = k.ordnerFehler.get(pfad);
      if (fehler) throw fehler;
      const ordner = k.ordner.get(pfad);
      if (!ordner) throw Object.assign(new Error("Command failed"), { serverResponseCode: "NONEXISTENT" });
      return ordner;
    };
    let o = holen(zugang.ordner);
    const mail = (uid: number) => {
      const m = o.mails.get(uid);
      if (!m) throw new Error(`UID ${uid} gibt es nicht`);
      return m;
    };
    const schreiben = async (beschreibung: string, tun: () => void) => {
      tun();
      k.aufrufe.push(beschreibung);
      if (k.abbruchNachAktion) {
        k.abbruchNachAktion = false;
        throw new Error("Verbindung abgebrochen");
      }
    };
    return {
      uidValidity: o.uidValidity,
      praefix: k.praefix,
      async *neue(seit, ankuendigen) {
        const da = [...o.mails].filter(([uid]) => uid > seit).sort(([a], [b]) => a - b);
        ankuendigen?.(da.map(([uid]) => uid));
        for (const [uid, m] of da) if (!k.gesperrt.has(m.roh)) yield { uid, roh: m.roh };
      },
      einzeln: async (uid) => einzeln(k, o.mails.get(uid)?.roh),
      vorhandene: async (bis) => [...o.mails.keys()].filter((uid) => uid <= bis),
      ordner: async () => zielordner(k),
      alleOrdner: {
        auflisten: async () => alleMailordner(k),
        async oeffnen(pfad) {
          o = holen(pfad);
          return { uidValidity: o.uidValidity };
        },
      },
      async schliessen() {},
      ...(zugang.schreiben
        ? {
            bearbeiten: {
              gibtEs: async (uid) => o.mails.has(uid),
              roh: async (uid) => o.mails.get(uid)?.roh ?? null,
              flagge: (uid, flagge) => schreiben(`flagge ${uid} ${flagge}`, () => mail(uid).flaggen.add(flagge)),
              verschieben: (uid, ziel) =>
                schreiben(`verschieben ${uid} ${ziel}`, () => {
                  const z = k.ordner.get(ziel);
                  if (!z) throw new Error(`Ordner ${ziel} gibt es nicht`);
                  z.mails.set(z.naechste++, mail(uid));
                  o.mails.delete(uid);
                }),
              loeschen: (uid) =>
                schreiben(`loeschen ${uid}`, () => {
                  mail(uid);
                  o.mails.delete(uid);
                }),
            },
            ablage: testAblage(k, neuerOrdner, schreiben),
          }
        : {}),
    };
  };
  return { konto, einliefern, neuNummerieren, oeffnen, neuerOrdner };
}
