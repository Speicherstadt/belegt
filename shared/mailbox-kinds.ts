/** Wie Belegt ein Postfach abruft (quellen.art); steht auch in der Herkunft: system:<Art>:<Name des Postfachs> */
export const MAILBOX_KINDS = ["imap", "jmap", "gmail"] as const;
export type MailboxKind = (typeof MAILBOX_KINDS)[number];

/** Ob Belegt dort etwas ändern kann: Aktionen nach dem Abholen und Zurücklegen aus dem Archiv. Bei Google Workspace (Gmail API) hat es nur Leserechte (server/mail/gmail.ts) */
const WRITABLE: Record<MailboxKind, boolean> = { imap: true, jmap: true, gmail: false };
export const canWriteToMailbox = ({ art }: { art: MailboxKind }) => WRITABLE[art];
