import { createHash } from "node:crypto";
import PostalMime from "postal-mime";
import { withoutForwardedBcc } from "./mail-head.ts";

/*
 * Zerlegt eine Mail (RFC 5322, .eml) für Suche und Anzeige. Aufbewahrt wird immer das Original: Diese Angaben
 * werden daraus abgeleitet und lassen sich jederzeit neu erzeugen. Der Hash über die Rohdaten belegt, welche
 * Datei gemeint ist.
 */

export interface MailAddress {
  name: string;
  address: string;
}

export interface MailAttachment {
  fileName: string | null;
  /** Inhalt des Anhangs, für die Aufnahme als eigenes Dokument */
  bytes: Uint8Array;
  mimeType: string;
  size: number;
  sha256: string;
  /** im Text eingebettet (Content-ID), etwa ein Logo */
  embedded: boolean;
}

export interface ParsedMail {
  /** SHA-256 der Rohdaten */
  sha256: string;
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  /** „Reply-To“ */
  antwortAn: MailAddress[];
  subject: string;
  /** Sendezeit als ISO 8601; null, wenn der Kopf fehlt oder kein Datum ist */
  date: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  /** Message-IDs aus References, für den Verlauf einer Unterhaltung */
  references: string[];
  text: string;
  /** HTML-Teil, wie er in der Mail steht; leer ohne */
  html: string;
  attachments: MailAttachment[];
  /** Was von der Mail nicht gelesen ist und warum, für das Log; nennt nie Inhalt der Mail. null: alles gelesen */
  ungelesen: string | null;
  /** false: Die Mail lässt sich nicht zerlegen, gelesen ist höchstens ihr Kopf */
  zerlegt: boolean;
}

/** Eine Zeile einer Mail hat höchstens 998 Zeichen (RFC 5322, 2.1.1); der Index in Postgres fasst 2704 Bytes */
const MAX_ZEILE = 998;
/** Betreff und Dateinamen gehen in den Suchindex, der je Dokument höchstens 1 MB fasst */
const MAX_NAME = 2_000;
/**
 * So viele Bytes Text gehen in Anzeige und Suche; das Original bleibt vollständig. Der Suchindex von Postgres fasst 1 MB
 * je Dokument und kann mehr Platz brauchen als der Text selbst. Die Grenze liegt mit Abstand unter dem, was gemessen für
 * jede Art Text passt, damit Titel, Tags, Korrespondent und Felder auch später noch Platz haben.
 */
const MAX_TEXT_BYTES = 200_000;
/** Kopf, den Belegt noch liest, wenn sich die ganze Mail nicht zerlegen lässt */
const MAX_KOPF = 1024 * 1024;

/** Postgres speichert U+0000 nicht in text; in Kopf und Text einer Mail trägt es nichts */
const withoutNullCharacters = <T extends string | null | undefined>(value: T): T =>
  value?.replaceAll("\u0000", "") as T;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

type ParsedAddress = { name: string; address?: string; group?: ParsedAddress[] };

/** Gruppen („Team: a@x, b@y;“) aufgelöst, ohne Einträge ohne Adresse */
function parseAddresses(addresses: ParsedAddress[] | undefined): MailAddress[] {
  return (addresses ?? []).flatMap((a) =>
    a.group
      ? parseAddresses(a.group)
      : a.address
        ? [{ name: withoutNullCharacters(a.name), address: withoutNullCharacters(a.address).toLowerCase() }]
        : [],
  );
}

function isoDate(value: string | undefined): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  // Jahre außerhalb von 0 bis 9999 schreibt toISOString sechsstellig (+010000-…), das nimmt Postgres nicht an, das Jahr 0 auch nicht; ein
  // solches Datum ist ohnehin nicht echt, die Mail kommt trotzdem ins Archiv
  const iso = new Date(time).toISOString();
  return /^(?!0000)\d{4}-/.test(iso) ? iso : null;
}

/** Message-IDs aus einem Kopf wie References: „<a@x> <b@y>“ */
function messageIds(value: string | undefined): string[] {
  return withoutNullCharacters(value)?.match(/<[^<>\s]+>/g) ?? [];
}

// Benannte Zeichen von HTML 4 für U+00A0 bis U+00FF, in dieser Reihenfolge (HTML 4.01, Abschnitt 24.2)
const LATIN1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute " +
  "micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig " +
  "Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash " +
  "Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute " +
  "ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc " +
  "uuml yacute thorn yuml";

const ENTITIES: Record<string, string> = {
  ...Object.fromEntries(LATIN1.split(" ").map((n, i) => [n, String.fromCodePoint(0xa0 + i)])),
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  euro: "€",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  hellip: "…",
  bull: "•",
  trade: "™",
};

/** Zeichenreferenzen in einem Durchgang, damit „&amp;uuml;“ zu „&uuml;“ wird; Unbekanntes bleibt stehen */
function decodeEntities(html: string): string {
  return html.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]*));/g, (raw, decimal, hex, name) => {
    if (name) return ENTITIES[name] ?? raw;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
  });
}

/** Text der Mail; ohne Textteil aus dem HTML, ohne Tags und Skripte */
function plainText(text: string | undefined, html: string | undefined): string {
  if (text?.trim()) return text.trim();
  if (!html) return "";
  // Ein Skript ohne Ende reicht bis zum Schluss, und Tags gibt es nur bis zum letzten „>“: So sucht kein Ausdruck von
  // jeder Stelle aus vergeblich bis ans Ende
  const ohneSkripte = html.replace(/<(script|style)[\s\S]*?(?:<\/\1>|$)/gi, " ");
  const ende = ohneSkripte.lastIndexOf(">") + 1;
  const withoutTags = ohneSkripte.slice(0, ende).replace(/<[^>]+>/g, " ") + ohneSkripte.slice(ende);
  // erst nach den Tags, sonst würde „&lt;b&gt;“ als Tag entfernt; &nbsp; wird zu U+00A0 und fällt unter \s
  return decodeEntities(withoutTags).replace(/\s+/g, " ").trim();
}

/** Der Anfang eines Textes, höchstens MAX_TEXT_BYTES und ohne angeschnittenes Zeichen am Ende */
const textStart = (text: string) =>
  // stream hält ein unvollständiges Zeichen am Ende zurück
  new TextDecoder().decode(Buffer.from(text.slice(0, MAX_TEXT_BYTES)).subarray(0, MAX_TEXT_BYTES), { stream: true });

/** Eine Angabe für eine Spalte mit Index; null, wenn sie dafür zu lang ist */
const kurz = (value: string | null | undefined) => (value && Buffer.byteLength(value) <= MAX_ZEILE ? value : null);

async function zerlegen(raw: Uint8Array): Promise<ParsedMail> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const sender = parseAddresses(mail.from ? [mail.from as ParsedAddress] : [])[0] ?? null;
  const messageId = messageIds(mail.messageId)[0] ?? null;
  const ganzerText = plainText(
    withoutForwardedBcc(withoutNullCharacters(mail.text) ?? ""),
    withoutForwardedBcc(withoutNullCharacters(mail.html) ?? ""),
  );
  const text = textStart(ganzerText);
  const ungelesen = [
    sender && !kurz(sender.address) && "Absender (zu lang)",
    messageId && !kurz(messageId) && "Message-ID (zu lang)",
    text.length < ganzerText.length && "Text nach dem Anfang",
  ].filter(Boolean);
  return {
    sha256: sha256(raw),
    from: sender && kurz(sender.address) ? sender : null,
    to: parseAddresses(mail.to as ParsedAddress[] | undefined),
    cc: parseAddresses(mail.cc as ParsedAddress[] | undefined),
    antwortAn: parseAddresses(mail.replyTo as ParsedAddress[] | undefined),
    subject: withoutNullCharacters(mail.subject)?.trim().slice(0, MAX_NAME) ?? "",
    date: isoDate(mail.date),
    messageId: kurz(messageId),
    inReplyTo: messageIds(mail.inReplyTo)[0] ?? null,
    references: messageIds(mail.references),
    text,
    html: mail.html ?? "",
    attachments: mail.attachments.map((a) => {
      const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      return {
        fileName: withoutNullCharacters(a.filename)?.slice(0, MAX_NAME) ?? null,
        bytes,
        mimeType: withoutNullCharacters(a.mimeType),
        size: bytes.byteLength,
        sha256: sha256(bytes),
        embedded: a.disposition === "inline" && Boolean(a.contentId),
      };
    }),
    ungelesen: ungelesen.join(", ") || null,
    zerlegt: true,
  };
}

/** Der Kopf bis zur ersten Leerzeile, höchstens MAX_KOPF */
export function kopfVon(raw: Uint8Array): Uint8Array {
  // latin1 bildet jedes Byte auf genau ein Zeichen ab
  const anfang = Buffer.from(raw.subarray(0, MAX_KOPF)).toString("latin1");
  const leerzeile = /\r?\n\r?\n/.exec(anfang);
  return raw.subarray(0, leerzeile ? leerzeile.index : MAX_KOPF);
}

/** Eine Mail ohne Angaben: nur das Original zählt */
export const ohneAngaben = (raw: Uint8Array, ungelesen: string): ParsedMail => ({
  sha256: sha256(raw),
  from: null,
  to: [],
  cc: [],
  antwortAn: [],
  subject: "",
  date: null,
  messageId: null,
  inReplyTo: null,
  references: [],
  text: "",
  html: "",
  attachments: [],
  ungelesen,
  zerlegt: false,
});

/** Zu wenig Arbeitsspeicher; ein RangeError ist aber auch eine zu tiefe Verschachtelung, und die bleibt */
export const outOfMemory = (err: unknown) => err instanceof RangeError && /memory|allocation/i.test(err.message);

/**
 * Liest die Angaben einer Mail. Lässt sie sich nicht zerlegen (postal-mime begrenzt Ebenen, Teile und Kopf), bleiben die
 * Angaben aus ihrem Kopf, sonst keine; archiviert wird sie in jedem Fall. Wirft nur, wenn gerade der Arbeitsspeicher
 * fehlt: Später lässt sich dieselbe Mail ganz lesen
 */
export async function parseEml(raw: Uint8Array): Promise<ParsedMail> {
  try {
    return await zerlegen(raw);
  } catch (err) {
    if (outOfMemory(err)) throw err;
    const grund = `Text und Anhänge (${(err as { code?: string }).code ?? "nicht zerlegbar"})`;
    try {
      const kopf = await zerlegen(kopfVon(raw));
      return { ...kopf, sha256: sha256(raw), text: "", html: "", attachments: [], ungelesen: grund, zerlegt: false };
    } catch (kopfFehler) {
      if (outOfMemory(kopfFehler)) throw kopfFehler;
      return ohneAngaben(raw, `alle Angaben und ${grund}`);
    }
  }
}
