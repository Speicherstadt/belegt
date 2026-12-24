import PostalMime from "postal-mime";
import { sha256Von } from "../dokumente/doppelt.ts";
import type { Delivery, Envelope } from "./deliveries.ts";
import { emlLesen, type Mail } from "./eml.ts";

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

/** Die Adresse vor „, Expanded: …“ oder „, Forwarded: …“; null, wenn dort keine einzelne Adresse steht */
const address = (value: string): string | null =>
  /^<?([^\s<>,;]+@[^\s<>,;]+?)>?(?:\s*,\s*(?:Expanded|Forwarded)\s*:.*)?$/i.exec(value)?.[1] ?? null;

/** Absender und Empfänger aus dem Textteil; null, sobald etwas fehlt, doppelt oder keine Adresse ist */
function readEnvelope(text: string, containedId: string | null): Envelope | null {
  const fields = text.split(/\r?\n/).flatMap((line) => {
    const [, name, value] = /^([A-Za-z-]+):\s*(.*?)\s*$/.exec(line) ?? [];
    return name ? [{ name: name.toLowerCase(), value: value ?? "" }] : [];
  });
  const values = (...names: string[]) => fields.filter((f) => names.includes(f.name)).map((f) => f.value);
  const [senders, ids] = [values("sender"), values("message-id")];
  if (senders.length !== 1 || ids.length !== 1) return null;
  if (containedId && ids[0] !== containedId) return null;
  // „<>“ ist der leere Absender einer Unzustellbarkeitsmeldung
  const sender = senders[0] === "<>" ? "" : address(senders[0]!);
  const recipients = values(...RECIPIENTS).map(address);
  if (sender === null || !recipients.length) return null;
  const valid = recipients.filter((r) => r !== null);
  return valid.length === recipients.length ? { sender, recipients: valid } : null;
}

/** Liest einen Journalbericht; null, wenn die Mail keiner ist */
export async function readJournalReport(raw: Uint8Array): Promise<JournalReport | null> {
  const report = await parse(raw);
  if (!report.headers.some((h) => HEADERS.includes(h.key))) return null;
  // Bei einer geschützten Mail (IRM) folgt der unveränderten Fassung eine entschlüsselte; maßgeblich ist die erste
  const attachment = report.attachments.find((a) => a.mimeType === "message/rfc822");
  if (!attachment || typeof attachment.content === "string") return { contained: null, envelope: null };
  const contained = new Uint8Array(attachment.content);
  const envelope = readEnvelope(report.text ?? "", (await emlLesen(contained)).messageId);
  return envelope ? { contained, envelope } : { contained: null, envelope: null };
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
