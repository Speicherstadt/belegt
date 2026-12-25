import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { emlLesen } from "./eml.ts";
import type { MailboxStore, StoredAddress } from "./mailbox-store.ts";

/*
 * Legt eine Mail in den geöffneten Ordner (return-mail.ts), wenn sie nicht schon da ist. Was hier als geprüft
 * herauskommt, nimmt der Abruf nicht noch einmal auf (returned-mails.ts). Darum gilt eine Fassung nur dann als geprüft,
 * wenn sie Byte für Byte bekannt ist oder Belegt sie eben selbst abgelegt und mit gleichem Inhalt zurückgelesen hat.
 */

export interface MailToPlace {
  raw: Uint8Array;
  sha256: string;
  sentAt: Date | null;
  /** Hashes, unter denen frühere Versuche diese Mail geprüft zurückgelesen haben */
  knownVersions: string[];
}

export interface PlacedMail {
  /** false: Sie lag schon da */
  placed: boolean;
  /** Geprüfte Fassung mit ihrer Adresse; null: Belegt weiß nicht sicher, wie das Postfach sie gespeichert hat */
  verified: { address: StoredAddress; sha256: string } | null;
}

/** So viele gleich aussehende Mails liest Belegt im Zielordner höchstens */
const MAX_CANDIDATES = 10;

/**
 * Dieselbe Mail in anderen Bytes, etwa nach dem Umschreiben durch Exchange? Kopf, Text und Anhänge müssen gleich sein; eine
 * gleiche Message-ID reicht nicht. Was sich nicht ganz lesen lässt, gilt als verschieden
 */
export async function sameContent(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  const [x, y] = [await emlLesen(a), await emlLesen(b)];
  if (!x.zerlegt || !y.zerlegt || x.ungelesen || y.ungelesen) return false;
  const essence = (m: typeof x) =>
    JSON.stringify([
      m.messageId,
      m.betreff,
      m.datum,
      m.von?.adresse,
      m.an.map((p) => p.adresse),
      m.kopie.map((p) => p.adresse),
      m.text.replace(/\s+/g, " ").trim(),
      m.anhaenge.map((f) => f.sha256),
    ]);
  return essence(x) === essence(y);
}

const isKnown = (mail: MailToPlace, sha256: string) => sha256 === mail.sha256 || mail.knownVersions.includes(sha256);

/** Die Mail im geöffneten Ordner; ungeprüft, wenn nur ihr Inhalt gleich ist */
async function findStored(store: MailboxStore, mail: MailToPlace) {
  const { messageId } = await emlLesen(mail.raw);
  const similar: StoredAddress[] = [];
  for (const address of (await store.find({ messageId, size: mail.raw.byteLength })).slice(-MAX_CANDIDATES)) {
    const raw = await store.load(address);
    if (!raw) continue;
    const sha256 = sha256Of(raw);
    if (isKnown(mail, sha256)) return { address, verified: { address, sha256 } };
    if (await sameContent(mail.raw, raw)) similar.push(address);
  }
  return similar[0] ? { address: similar[0], verified: null } : null;
}

/** Liest eine eben abgelegte Mail zurück. Ab hier liegt sie im Postfach: Ein Fehler heißt nur, dass sie ungeprüft bleibt */
async function readBack(store: MailboxStore, mail: MailToPlace, address: StoredAddress) {
  const raw = await store.load(address).catch(() => null);
  if (!raw) return null;
  const sha256 = sha256Of(raw);
  const matches = isKnown(mail, sha256) || (await sameContent(mail.raw, raw).catch(() => false));
  return matches ? { address, sha256 } : null;
}

export async function placeMail(store: MailboxStore, mail: MailToPlace): Promise<PlacedMail> {
  const found = await findStored(store, mail);
  if (found) {
    await store.keep(found.address);
    return { placed: false, verified: found.verified };
  }
  const { address, existed } = await store.append(mail.raw, mail.sentAt);
  if (!existed) return { placed: true, verified: address && (await readBack(store, mail, address)) };
  // Nur JMAP: Der Server hat sie nicht angenommen, weil er schon eine hat, die er für dieselbe hält
  const raw = address && (await store.load(address));
  const sha256 = raw && sha256Of(raw);
  if (!address || !raw || !sha256 || !(isKnown(mail, sha256) || (await sameContent(mail.raw, raw))))
    throw Object.assign(new Error("JMAP: alreadyExists"), { typ: "alreadyExists" });
  await store.keep(address);
  return { placed: false, verified: isKnown(mail, sha256) ? { address, sha256 } : null };
}
