import { createHash } from "node:crypto";
import PostalMime from "postal-mime";
import { withoutForwardedBcc } from "./mail-head.ts";

/*
 * Zerlegt eine Mail (RFC 5322, .eml) für Suche und Anzeige. Aufbewahrt wird immer das Original: Diese Angaben
 * werden daraus abgeleitet und lassen sich jederzeit neu erzeugen. Der Hash über die Rohdaten belegt, welche
 * Datei gemeint ist.
 */

export interface Person {
  name: string;
  adresse: string;
}

export interface Anhang {
  dateiname: string | null;
  /** Inhalt des Anhangs, für die Aufnahme als eigenes Dokument */
  bytes: Uint8Array;
  mimeType: string;
  groesse: number;
  sha256: string;
  /** im Text eingebettet (Content-ID), etwa ein Logo */
  eingebettet: boolean;
}

export interface Mail {
  /** SHA-256 der Rohdaten */
  sha256: string;
  von: Person | null;
  an: Person[];
  kopie: Person[];
  /** „Reply-To“ */
  antwortAn: Person[];
  betreff: string;
  /** Sendezeit als ISO 8601; null, wenn der Kopf fehlt oder kein Datum ist */
  datum: string | null;
  messageId: string | null;
  antwortAuf: string | null;
  /** Message-IDs aus References, für den Verlauf einer Unterhaltung */
  verweise: string[];
  text: string;
  /** HTML-Teil, wie er in der Mail steht; leer ohne */
  html: string;
  anhaenge: Anhang[];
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
const ohneNull = <T extends string | null | undefined>(wert: T): T => wert?.replaceAll("\u0000", "") as T;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

type Adresse = { name: string; address?: string; group?: Adresse[] };

/** Gruppen („Team: a@x, b@y;“) aufgelöst, ohne Einträge ohne Adresse */
function personen(liste: Adresse[] | undefined): Person[] {
  return (liste ?? []).flatMap((a) =>
    a.group
      ? personen(a.group)
      : a.address
        ? [{ name: ohneNull(a.name), adresse: ohneNull(a.address).toLowerCase() }]
        : [],
  );
}

function isoDatum(wert: string | undefined): string | null {
  if (!wert) return null;
  const zeit = Date.parse(wert);
  if (Number.isNaN(zeit)) return null;
  // Jahre außerhalb von 0 bis 9999 schreibt toISOString sechsstellig (+010000-…), das nimmt Postgres nicht an, das Jahr 0 auch nicht; ein
  // solches Datum ist ohnehin nicht echt, die Mail kommt trotzdem ins Archiv
  const iso = new Date(zeit).toISOString();
  return /^(?!0000)\d{4}-/.test(iso) ? iso : null;
}

/** Message-IDs aus einem Kopf wie References: „<a@x> <b@y>“ */
function messageIds(wert: string | undefined): string[] {
  return ohneNull(wert)?.match(/<[^<>\s]+>/g) ?? [];
}

// Benannte Zeichen von HTML 4 für U+00A0 bis U+00FF, in dieser Reihenfolge (HTML 4.01, Abschnitt 24.2)
const LATIN1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute " +
  "micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig " +
  "Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash " +
  "Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute " +
  "ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc " +
  "uuml yacute thorn yuml";

const ZEICHEN: Record<string, string> = {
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
function zeichenAufloesen(html: string): string {
  return html.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]*));/g, (roh, dez, hex, name) => {
    if (name) return ZEICHEN[name] ?? roh;
    const code = dez ? Number(dez) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : roh;
  });
}

/** Text der Mail; ohne Textteil aus dem HTML, ohne Tags und Skripte */
function klartext(text: string | undefined, html: string | undefined): string {
  if (text?.trim()) return text.trim();
  if (!html) return "";
  // Ein Skript ohne Ende reicht bis zum Schluss, und Tags gibt es nur bis zum letzten „>“: So sucht kein Ausdruck von
  // jeder Stelle aus vergeblich bis ans Ende
  const ohneSkripte = html.replace(/<(script|style)[\s\S]*?(?:<\/\1>|$)/gi, " ");
  const ende = ohneSkripte.lastIndexOf(">") + 1;
  const ohneTags = ohneSkripte.slice(0, ende).replace(/<[^>]+>/g, " ") + ohneSkripte.slice(ende);
  // erst nach den Tags, sonst würde „&lt;b&gt;“ als Tag entfernt; &nbsp; wird zu U+00A0 und fällt unter \s
  return zeichenAufloesen(ohneTags).replace(/\s+/g, " ").trim();
}

/** Der Anfang eines Textes, höchstens MAX_TEXT_BYTES und ohne angeschnittenes Zeichen am Ende */
const textStart = (text: string) =>
  // stream hält ein unvollständiges Zeichen am Ende zurück
  new TextDecoder().decode(Buffer.from(text.slice(0, MAX_TEXT_BYTES)).subarray(0, MAX_TEXT_BYTES), { stream: true });

/** Eine Angabe für eine Spalte mit Index; null, wenn sie dafür zu lang ist */
const kurz = (wert: string | null | undefined) => (wert && Buffer.byteLength(wert) <= MAX_ZEILE ? wert : null);

async function zerlegen(roh: Uint8Array): Promise<Mail> {
  const mail = await PostalMime.parse(roh, { attachmentEncoding: "arraybuffer" });
  const von = personen(mail.from ? [mail.from as Adresse] : [])[0] ?? null;
  const messageId = messageIds(mail.messageId)[0] ?? null;
  const ganzerText = klartext(
    withoutForwardedBcc(ohneNull(mail.text) ?? ""),
    withoutForwardedBcc(ohneNull(mail.html) ?? ""),
  );
  const text = textStart(ganzerText);
  const ungelesen = [
    von && !kurz(von.adresse) && "Absender (zu lang)",
    messageId && !kurz(messageId) && "Message-ID (zu lang)",
    text.length < ganzerText.length && "Text nach dem Anfang",
  ].filter(Boolean);
  return {
    sha256: sha256(roh),
    von: von && kurz(von.adresse) ? von : null,
    an: personen(mail.to as Adresse[] | undefined),
    kopie: personen(mail.cc as Adresse[] | undefined),
    antwortAn: personen(mail.replyTo as Adresse[] | undefined),
    betreff: ohneNull(mail.subject)?.trim().slice(0, MAX_NAME) ?? "",
    datum: isoDatum(mail.date),
    messageId: kurz(messageId),
    antwortAuf: messageIds(mail.inReplyTo)[0] ?? null,
    verweise: messageIds(mail.references),
    text,
    html: mail.html ?? "",
    anhaenge: mail.attachments.map((a) => {
      const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      return {
        dateiname: ohneNull(a.filename)?.slice(0, MAX_NAME) ?? null,
        bytes,
        mimeType: ohneNull(a.mimeType),
        groesse: bytes.byteLength,
        sha256: sha256(bytes),
        eingebettet: a.disposition === "inline" && Boolean(a.contentId),
      };
    }),
    ungelesen: ungelesen.join(", ") || null,
    zerlegt: true,
  };
}

/** Der Kopf bis zur ersten Leerzeile, höchstens MAX_KOPF */
export function kopfVon(roh: Uint8Array): Uint8Array {
  // latin1 bildet jedes Byte auf genau ein Zeichen ab
  const anfang = Buffer.from(roh.subarray(0, MAX_KOPF)).toString("latin1");
  const leerzeile = /\r?\n\r?\n/.exec(anfang);
  return roh.subarray(0, leerzeile ? leerzeile.index : MAX_KOPF);
}

/** Eine Mail ohne Angaben: nur das Original zählt */
export const ohneAngaben = (roh: Uint8Array, ungelesen: string): Mail => ({
  sha256: sha256(roh),
  von: null,
  an: [],
  kopie: [],
  antwortAn: [],
  betreff: "",
  datum: null,
  messageId: null,
  antwortAuf: null,
  verweise: [],
  text: "",
  html: "",
  anhaenge: [],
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
export async function emlLesen(roh: Uint8Array): Promise<Mail> {
  try {
    return await zerlegen(roh);
  } catch (err) {
    if (outOfMemory(err)) throw err;
    const grund = `Text und Anhänge (${(err as { code?: string }).code ?? "nicht zerlegbar"})`;
    try {
      const kopf = await zerlegen(kopfVon(roh));
      return { ...kopf, sha256: sha256(roh), text: "", html: "", anhaenge: [], ungelesen: grund, zerlegt: false };
    } catch (kopfFehler) {
      if (outOfMemory(kopfFehler)) throw kopfFehler;
      return ohneAngaben(roh, `alle Angaben und ${grund}`);
    }
  }
}
