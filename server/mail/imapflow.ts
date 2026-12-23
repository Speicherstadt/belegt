import { imapOptions, supportsTargeted } from "@speicherstadt/mail/imap";
import { ImapFlow } from "imapflow";
import { papierkorbName } from "./papierkorb.ts";
import type { MailboxEditor, OpenImapMailbox } from "./polling.ts";

/**
 * Öffnet ein Postfach mit imapflow und @speicherstadt/mail (TLS oder verpflichtendes STARTTLS, nie Anmeldung im
 * Klartext). Zum Abholen nur lesend (EXAMINE): nichts wird als gelesen markiert oder gelöscht. Mit schreiben (SELECT)
 * für die Aktionen nach dem Abholen; jede läuft über die UID (imapflow-Doku: messageFlagsAdd, messageMove,
 * messageDelete mit `{ uid: true }`). Die Methoden geben bei Ablehnung false zurück, statt zu werfen; das wird hier
 * zum Fehler.
 */
export const openImapMailbox: OpenImapMailbox = async (connection) => {
  const client = new ImapFlow(
    imapOptions({
      host: connection.host,
      port: connection.port,
      security: connection.tls ? "tls" : "starttls",
      user: connection.username,
      ...(connection.accessToken ? { accessToken: connection.accessToken } : { password: connection.password }),
    }),
  );
  // Scheitert Anmeldung oder Ordner, bleibt sonst die Verbindung bis zum Zeitlimit von imapflow offen
  const mailbox = await (async () => {
    await client.connect();
    return client.mailboxOpen(connection.folder, { readOnly: !connection.writable });
  })().catch((err) => {
    client.close();
    throw err;
  });
  const checkResult = (ok: unknown, operation: string) => {
    if (!ok) throw new Error(`IMAP: ${operation} abgelehnt`);
  };
  // Ohne UIDPLUS (RFC 4315) schickt imapflow ein einfaches EXPUNGE, das alle als \Deleted markierten Mails des Ordners
  // entfernt, auch nie archivierte (imapflow commands/expunge.js); ohne MOVE (RFC 6851) gilt das auch fürs Verschieben
  // (commands/move.js: COPY und messageDelete). Dann lieber nichts tun.
  const ensureUidScoped = (operation: string, action: "delete" | "move") => {
    if (supportsTargeted(client.capabilities, action)) return;
    throw new Error(
      `IMAP: ${operation} abgelehnt, der Server kann kein UIDPLUS; es würde auch andere als gelöscht markierte Mails entfernen`,
    );
  };
  const editor: MailboxEditor = {
    async exists(uid) {
      const matches = await client.search({ uid: String(uid) }, { uid: true });
      return Array.isArray(matches) && matches.includes(uid);
    },
    async raw(uid) {
      const n = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      return n && n.uid === uid && n.source ? new Uint8Array(n.source) : null;
    },
    async flag(uid, flagge) {
      checkResult(await client.messageFlagsAdd(String(uid), [flagge], { uid: true }), "Markieren");
    },
    async move(uid, target) {
      ensureUidScoped("Verschieben", "move");
      checkResult(await client.messageMove(String(uid), target, { uid: true }), "Verschieben");
    },
    // \Deleted und UID EXPUNGE (RFC 4315): nur diese UID
    async delete(uid) {
      ensureUidScoped("Löschen", "delete");
      checkResult(await client.messageDelete(String(uid), { uid: true }), "Löschen");
    },
  };
  return {
    uidValidity: Number(mailbox.uidValidity),
    async *messagesAfter(afterUid: number) {
      // Ein UID-Bereich „n:*“ liefert immer die letzte Nachricht, auch wenn ihre UID kleiner ist; deshalb filtern
      for await (const n of client.fetch(`${afterUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
        if (n.uid > afterUid && n.source) yield { uid: n.uid, raw: new Uint8Array(n.source) };
      }
    },
    async folder() {
      return (await client.list()).map((o) => ({
        id: o.path,
        pfad: o.path,
        papierkorb: o.specialUse === "\\Trash" || papierkorbName(o.name),
      }));
    },
    ...(connection.writable ? { editor: editor } : {}),
    async close() {
      await client.logout();
    },
  };
};
