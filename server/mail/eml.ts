import { createHash } from "node:crypto";
import PostalMime from "postal-mime";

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
  subject: string;
  /** Sendezeit als ISO 8601; null, wenn der Kopf fehlt oder kein Datum ist */
  date: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  /** Message-IDs aus References, für den Verlauf einer Unterhaltung */
  references: string[];
  text: string;
  attachments: MailAttachment[];
}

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
  // Jahre außerhalb von 0 bis 9999 schreibt toISOString sechsstellig (+010000-…), das nimmt Postgres nicht an; ein
  // solches Datum ist ohnehin nicht echt, die Mail kommt trotzdem ins Archiv
  const iso = new Date(time).toISOString();
  return /^\d{4}-/.test(iso) ? iso : null;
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
  const withoutTags = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ");
  // erst nach den Tags, sonst würde „&lt;b&gt;“ als Tag entfernt; &nbsp; wird zu U+00A0 und fällt unter \s
  return decodeEntities(withoutTags).replace(/\s+/g, " ").trim();
}

export async function parseEml(raw: Uint8Array): Promise<ParsedMail> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const sender = parseAddresses(mail.from ? [mail.from as ParsedAddress] : [])[0] ?? null;
  return {
    sha256: sha256(raw),
    from: sender,
    to: parseAddresses(mail.to as ParsedAddress[] | undefined),
    cc: parseAddresses(mail.cc as ParsedAddress[] | undefined),
    subject: withoutNullCharacters(mail.subject)?.trim() ?? "",
    date: isoDate(mail.date),
    messageId: messageIds(mail.messageId)[0] ?? null,
    inReplyTo: messageIds(mail.inReplyTo)[0] ?? null,
    references: messageIds(mail.references),
    text: plainText(withoutNullCharacters(mail.text), withoutNullCharacters(mail.html)),
    attachments: mail.attachments.map((a) => {
      const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      return {
        fileName: withoutNullCharacters(a.filename),
        bytes,
        mimeType: withoutNullCharacters(a.mimeType),
        size: bytes.byteLength,
        sha256: sha256(bytes),
        embedded: a.disposition === "inline" && Boolean(a.contentId),
      };
    }),
  };
}
