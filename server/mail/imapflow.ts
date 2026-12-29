import { imapOptions, supportsTargeted } from "@speicherstadt/mail/imap";
import { ImapFlow } from "imapflow";
import { isEmptyMail } from "./empty-mail.ts";
import { mailFolders } from "./mail-folders.ts";
import { imapStore } from "./mailbox-store.ts";
import type { Bearbeiten, OpenImapMailbox } from "./polling.ts";
import { sentFolders } from "./sent-folders.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/** Null Bytes oder nur Leerraum heißen: nicht herausgegeben */
const hasContent = (source?: Buffer): source is Buffer => !!source && !isEmptyMail(source);

/** Der Server hat den Befehl abgelehnt; Drosselung und Abbruch der Verbindung sind keine Ablehnung (imapflow tools.js) */
const isRefusal = (err: unknown) => {
  const { responseStatus, code } = (err ?? {}) as { responseStatus?: string; code?: string };
  return (responseStatus === "NO" || responseStatus === "BAD") && code !== "ETHROTTLE";
};
const refusedAsNull = (err: unknown) => {
  if (isRefusal(err)) return null;
  throw err;
};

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
  // Fällt die Verbindung weg, meldet imapflow das auch als Ereignis; ohne Empfänger beendet es den ganzen Prozess. Hier
  // ist nichts zu tun: Der laufende und jeder weitere Befehl schlägt fehl, und so steht der Fehler am Postfach
  client.on("error", () => {});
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
  const editor: Bearbeiten = {
    async gibtEs(uid) {
      const matches = await client.search({ uid: String(uid) }, { uid: true });
      return Array.isArray(matches) && matches.includes(uid);
    },
    async roh(uid) {
      const n = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      return n && n.uid === uid && n.source ? new Uint8Array(n.source) : null;
    },
    async flagge(uid, flagge) {
      checkResult(await client.messageFlagsAdd(String(uid), [flagge], { uid: true }), "Markieren");
    },
    async verschieben(uid, target) {
      ensureUidScoped("Verschieben", "move");
      checkResult(await client.messageMove(String(uid), target, { uid: true }), "Verschieben");
    },
    // \Deleted und UID EXPUNGE (RFC 4315): nur diese UID
    async loeschen(uid) {
      ensureUidScoped("Löschen", "delete");
      checkResult(await client.messageDelete(String(uid), { uid: true }), "Löschen");
    },
  };
  return {
    uidValidity: Number(mailbox.uidValidity),
    praefix: client.namespace?.prefix ?? "",
    async *messagesAfter(afterUid, ankuendigen) {
      // Ein UID-Bereich „n:*“ liefert immer die letzte Nachricht, auch wenn ihre UID kleiner ist; deshalb filtern und
      // erst nur die UIDs holen, sonst kommt die letzte Mail jedes Mal ganz mit. UIDNEXT ist dafür nicht verlässlich:
      // Nennt ein Server es zu klein, bliebe neue Mail still liegen.
      const bereich = `${afterUid + 1}:*`;
      const uids = new Set<number>();
      for await (const n of client.fetch(bereich, { uid: true }, { uid: true })) if (n.uid > afterUid) uids.add(n.uid);
      if (!uids.size) return;
      ankuendigen?.([...uids]);
      try {
        // Was erst seit der Liste ankam, holt der nächste Abruf: Von ihm wüsste niemand, wenn der Server es ausließe
        for await (const n of client.fetch(bereich, { uid: true, source: true }, { uid: true }))
          if (uids.has(n.uid) && hasContent(n.source)) yield { uid: n.uid, raw: new Uint8Array(n.source) };
      } catch (err) {
        // Eine einzige Mail genügt, und der Server lehnt den ganzen Befehl ab; die übrigen kommen dann einzeln
        if (!isRefusal(err)) throw err;
      }
    },
    async einzeln(uid) {
      const bereich = `${uid}:${uid}`;
      const roh = await (async () => {
        for await (const n of client.fetch(bereich, { uid: true, source: true }, { uid: true }))
          if (n.uid === uid && hasContent(n.source)) return new Uint8Array(n.source);
        return null;
      })().catch(refusedAsNull);
      if (roh) return roh;
      // Ein Server kann eine kaputte Mail auch ganz auslassen: Weg ist sie erst, wenn sie auch in der Liste fehlt
      // strict: Ohne Antwortzeile ist nichts gesagt; imapflow gäbe sonst eine leere Liste zurück
      const da = await client.search({ uid: String(uid) }, { uid: true, strict: true }).catch((err) => {
        if (err?.code === "InvalidSearchResponse") return false as const;
        throw err;
      });
      return Array.isArray(da) && !da.includes(uid) ? "weg" : null;
    },
    async vorhandene(bis) {
      const uids: number[] = [];
      for await (const n of client.fetch(`1:${bis}`, { uid: true }, { uid: true })) if (n.uid <= bis) uids.push(n.uid);
      return uids;
    },
    async folder() {
      const liste = await client.list();
      const gesendet = sentFolders(liste);
      return liste.map((o) => ({
        id: o.path,
        pfad: o.path,
        papierkorb: o.specialUse === "\\Trash" || isTrashFolderName(o.name),
        ...(gesendet.has(o.path) ? { gesendet: true as const } : {}),
      }));
    },
    alleOrdner: {
      auflisten: async () => mailFolders(await client.list()),
      async oeffnen(pfad) {
        const { uidValidity } = await client.mailboxOpen(pfad, { readOnly: true });
        return { uidValidity: Number(uidValidity) };
      },
    },
    ...(connection.writable ? { editor: editor, ablage: imapStore(client) } : {}),
    async close() {
      await client.logout();
    },
  };
};
