import PostalMime, { type Email } from "postal-mime";
import { sha256Von } from "../dokumente/doppelt.ts";
import type { Delivery, Envelope } from "./deliveries.ts";
import { emlLesen, kopfVon, type Mail } from "./eml.ts";

/*
 * Journalberichte von Exchange. Exchange schickt keine Kopie der Mail, sondern einen Bericht: im Textteil je Zeile ein
 * Feld mit Absender, Message-ID und allen Empfängern, die Mail unverändert als message/rfc822 dabei. Format nach
 * Microsoft, [MS-XJRNL] „Envelope-Part Structure“:
 *   Sender: a@x            (Pflicht, einmal; danach wahlweise On-Behalf-Of)
 *   Subject, Message-ID    (beliebige Reihenfolge, Message-ID ist Pflicht)
 *   To|Cc|Bcc|Recipient: b@x[, Expanded: verteiler@x | , Forwarded: c@x]
 *   Mailbox, SentUtc, ReceivedUtc   (wahlweise)
 * Die Kopfzeile kann jeder in eine Mail schreiben: Gelesen wird ein Bericht nur, wenn der Betreiber sagt, dass sein
 * Journal von Exchange kommt (SMTP_JOURNALBERICHTE), denn dann steckt jede Mail von außen selbst in einem Bericht.
 * Voraussetzung: Nur Exchange darf an die Journaladresse schreiben. Nimmt ein Mailserver dazwischen dort auch Mails von
 * anderen an, kommt ein erfundener Bericht unverpackt bei Belegt an, und Belegt kann ihn nicht unterscheiden.
 */

/** Ohne Wert; beim Transport in Exchange heißt sie noch X-MS-Exchange-Organization-Journal-Report */
const HEADERS = ["x-ms-journal-report", "x-ms-exchange-organization-journal-report"];
const RECIPIENTS = ["to", "cc", "bcc", "recipient"];

export interface JournalReport {
  /** Die enthaltene Mail, Byte für Byte; null, wenn Belegt den Bericht nicht sicher lesen kann */
  contained: Uint8Array | null;
  /** Absender und Empfänger aus dem Bericht; null wie oben */
  envelope: Envelope | null;
}

const parse = (raw: Uint8Array) =>
  PostalMime.parse(raw, { attachmentEncoding: "arraybuffer", forceRfc822Attachments: true });

/** Zeichen, die in keiner Adresse stehen: Leerraum, Steuerzeichen (U+0000 nimmt Postgres nicht an), Trenner */
// biome-ignore lint/suspicious/noControlCharactersInRegex: gerade Steuerzeichen sollen auffallen
const NOT_IN_ADDRESS = /[\s\u0000-\u001f\u007f<>,;]/;

/**
 * Die Adresse vor „, Expanded: …“ oder „, Forwarded: …“; null, wenn dort keine einzelne Adresse steht. Mit indexOf und
 * trim statt einem Ausdruck: Eine Zeile kann beliebig lang sein, und so bleibt das Lesen linear
 */
function address(value: string): string | null {
  const comma = value.indexOf(",");
  const first = (comma < 0 ? value : value.slice(0, comma)).trim();
  if (comma >= 0) {
    const rest = value.slice(comma + 1);
    const colon = rest.indexOf(":");
    if (colon < 0 || !["expanded", "forwarded"].includes(rest.slice(0, colon).trim().toLowerCase())) return null;
  }
  const bare = first.startsWith("<") && first.endsWith(">") ? first.slice(1, -1) : first;
  const at = bare.lastIndexOf("@");
  return at > 0 && at < bare.length - 1 && !NOT_IN_ADDRESS.test(bare) ? bare : null;
}

/** Feld und Wert einer Zeile „Feld: Wert“ */
function field(line: string): { name: string; value: string }[] {
  const colon = line.indexOf(":");
  return colon < 0 ? [] : [{ name: line.slice(0, colon).toLowerCase(), value: line.slice(colon + 1).trim() }];
}

/** Absender und Empfänger aus dem Textteil; null, sobald etwas fehlt, doppelt oder keine Adresse ist */
function readEnvelope(text: string, contained: Mail): Envelope | null {
  const fields = text.split("\n").flatMap(field);
  const values = (...names: string[]) => fields.filter((f) => names.includes(f.name)).map((f) => f.value);
  const [senders, ids] = [values("sender"), values("message-id")];
  if (senders.length !== 1 || ids.length !== 1) return null;
  if (contained.messageId && ids[0] !== contained.messageId) return null;
  // „<>“ ist der leere Absender einer Unzustellbarkeitsmeldung
  const sender = senders[0] === "<>" ? "" : address(senders[0]!);
  const recipients = values(...RECIPIENTS).map(address);
  if (sender === null || !recipients.length) return null;
  const valid = recipients.filter((r) => r !== null);
  return valid.length === recipients.length ? { sender, recipients: valid } : null;
}

const UNREADABLE: JournalReport = { contained: null, envelope: null };
const isReport = (mail: Email) => mail.headers.some((h) => HEADERS.includes(h.key));
/** Dasselbe am rohen Kopf, ohne ihn zu zerlegen */
const namesReport = (head: Uint8Array) =>
  Buffer.from(head)
    .toString("latin1")
    .split("\n")
    .some((line) =>
      HEADERS.includes(
        line
          .slice(0, Math.max(0, line.indexOf(":")))
          .trim()
          .toLowerCase(),
      ),
    );

/** Liest einen Journalbericht; null, wenn die Mail keiner ist. Lässt er sich nicht zerlegen, entscheidet sein Kopf */
export async function readJournalReport(raw: Uint8Array): Promise<JournalReport | null> {
  const report = await parse(raw).catch((err: unknown) => {
    // Speicher oder Stapel reichten gerade nicht: kein Urteil über den Bericht, der Absender versucht es noch einmal
    if (err instanceof RangeError) throw err;
    return null;
  });
  if (!report) return namesReport(kopfVon(raw)) ? UNREADABLE : null;
  if (!isReport(report)) return null;
  // Bei einer geschützten Mail (IRM) folgt der unveränderten Fassung eine entschlüsselte; maßgeblich ist die erste
  const attachment = report.attachments.find((a) => a.mimeType === "message/rfc822");
  if (!attachment || typeof attachment.content === "string") return UNREADABLE;
  const contained = new Uint8Array(attachment.content);
  const mail = await emlLesen(contained);
  const envelope = mail.zerlegt ? readEnvelope(report.text ?? "", mail) : null;
  return envelope ? { contained, envelope } : UNREADABLE;
}

/**
 * Was aus einer Zustellung über das SMTP-Journal ins Archiv kommt: die Angaben der Mail, bei einem Bericht die der
 * enthaltenen, und die Zustellungen. Ein Bericht, den Belegt nicht lesen kann, kommt ohne Text und Anhänge: In beidem
 * könnten Blindkopien stehen.
 */
export async function readJournaled(
  raw: Uint8Array,
  envelope: Envelope,
  exchangeReports: boolean,
): Promise<{ mail: Mail; deliveries: Delivery[] }> {
  const report = await readJournalReport(raw);
  if (!report || !exchangeReports) {
    if (report)
      console.warn(
        "SMTP-Journal: Eine Mail trägt die Kopfzeile eines Journalberichts von Exchange. Kommt dein Journal von Exchange, setze SMTP_JOURNALBERICHTE=exchange (docs/eingang.md).",
      );
    return { mail: await emlLesen(raw), deliveries: [{ ...envelope, origin: "umschlag" }] };
  }
  if (!report.contained || !report.envelope) {
    console.error(`SMTP-Journal: Journalbericht nicht lesbar, nur als Original archiviert (SHA-256 ${sha256Von(raw)})`);
    return {
      mail: { ...(await emlLesen(raw)), text: "", anhaenge: [] },
      deliveries: [{ ...envelope, origin: "unlesbarer_bericht" }],
    };
  }
  return {
    mail: { ...(await emlLesen(report.contained)), sha256: sha256Von(raw) },
    deliveries: [
      { ...envelope, origin: "umschlag" },
      { ...report.envelope, origin: "journalbericht" },
    ],
  };
}
