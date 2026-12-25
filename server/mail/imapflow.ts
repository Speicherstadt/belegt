import { imapOptions, supportsTargeted } from "@speicherstadt/mail/imap";
import { ImapFlow } from "imapflow";
import type { Bearbeiten, Oeffnen } from "./abruf.ts";
import { mailFolders } from "./mail-folders.ts";
import { sentFolders } from "./sent-folders.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/** So viele Mails fragt Belegt auf einmal an */
const BLOCK = 20;

/**
 * Inhalte eines Blocks nach UID aufsteigend, denn der Stand ist die letzte UID: Käme eine größere zuerst und der Abruf
 * endete dann, fehlte die kleinere für immer. Eine zu frühe Mail bleibt liegen und kommt danach einzeln noch einmal, statt
 * im Speicher zu warten: Zwanzig große Mails wären sonst zugleich darin. Sortierte Server übertragen alles nur einmal
 */
async function* inUidOrder(client: ImapFlow, block: number[]) {
  const holen = async function* (bereich: string) {
    for await (const n of client.fetch(bereich, { uid: true, source: true }, { uid: true }))
      if (n.source) yield { uid: n.uid, roh: new Uint8Array(n.source) };
  };
  const offen = [...block];
  for await (const n of holen(`${block[0]}:${block.at(-1)}`))
    if (n.uid === offen[0]) {
      offen.shift();
      yield n;
    }
  // Zu früh gekommen oder inzwischen verschwunden; dann liefert der Server nichts
  for (const uid of offen) for await (const n of holen(`${uid}:${uid}`)) if (n.uid === uid) yield n;
}

/**
 * Öffnet ein Postfach mit imapflow und @speicherstadt/mail (TLS oder verpflichtendes STARTTLS, nie Anmeldung im
 * Klartext). Zum Abholen nur lesend (EXAMINE): nichts wird als gelesen markiert oder gelöscht. Mit schreiben (SELECT)
 * für die Aktionen nach dem Abholen; jede läuft über die UID (imapflow-Doku: messageFlagsAdd, messageMove,
 * messageDelete mit `{ uid: true }`). Die Methoden geben bei Ablehnung false zurück, statt zu werfen; das wird hier
 * zum Fehler.
 */
export const imapOeffnen: Oeffnen = async (zugang) => {
  const client = new ImapFlow(
    imapOptions({
      host: zugang.host,
      port: zugang.port,
      security: zugang.tls ? "tls" : "starttls",
      user: zugang.benutzer,
      ...(zugang.accessToken ? { accessToken: zugang.accessToken } : { password: zugang.passwort }),
    }),
  );
  // Scheitert Anmeldung oder Ordner, bleibt sonst die Verbindung bis zum Zeitlimit von imapflow offen
  const postfach = await (async () => {
    await client.connect();
    return client.mailboxOpen(zugang.ordner, { readOnly: !zugang.schreiben });
  })().catch((err) => {
    client.close();
    throw err;
  });
  const pruefen = (ok: unknown, was: string) => {
    if (!ok) throw new Error(`IMAP: ${was} abgelehnt`);
  };
  // Ohne UIDPLUS (RFC 4315) schickt imapflow ein einfaches EXPUNGE, das alle als \Deleted markierten Mails des Ordners
  // entfernt, auch nie archivierte (imapflow commands/expunge.js); ohne MOVE (RFC 6851) gilt das auch fürs Verschieben
  // (commands/move.js: COPY und messageDelete). Dann lieber nichts tun.
  const nurDieseUid = (was: string, aktion: "delete" | "move") => {
    if (supportsTargeted(client.capabilities, aktion)) return;
    throw new Error(
      `IMAP: ${was} abgelehnt, der Server kann kein UIDPLUS; es würde auch andere als gelöscht markierte Mails entfernen`,
    );
  };
  const bearbeiten: Bearbeiten = {
    async gibtEs(uid) {
      const treffer = await client.search({ uid: String(uid) }, { uid: true });
      return Array.isArray(treffer) && treffer.includes(uid);
    },
    async roh(uid) {
      const n = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      return n && n.uid === uid && n.source ? new Uint8Array(n.source) : null;
    },
    async flagge(uid, flagge) {
      pruefen(await client.messageFlagsAdd(String(uid), [flagge], { uid: true }), "Markieren");
    },
    async verschieben(uid, ziel) {
      nurDieseUid("Verschieben", "move");
      pruefen(await client.messageMove(String(uid), ziel, { uid: true }), "Verschieben");
    },
    // \Deleted und UID EXPUNGE (RFC 4315): nur diese UID
    async loeschen(uid) {
      nurDieseUid("Löschen", "delete");
      pruefen(await client.messageDelete(String(uid), { uid: true }), "Löschen");
    },
  };
  return {
    uidValidity: Number(postfach.uidValidity),
    async *neue(seitUid: number) {
      // Ein UID-Bereich „n:*“ liefert immer die letzte Nachricht, auch wenn ihre UID kleiner ist; deshalb filtern und
      // erst nur die UIDs holen, sonst kommt die letzte Mail jedes Mal ganz mit. UIDNEXT ist dafür nicht verlässlich:
      // Nennt ein Server es zu klein, bliebe neue Mail still liegen.
      const uids = new Set<number>();
      for await (const n of client.fetch(`${seitUid + 1}:*`, { uid: true }, { uid: true }))
        if (n.uid > seitUid) uids.add(n.uid);
      const neue = [...uids].toSorted((x, y) => x - y);
      // In Blöcken: Hört der Abruf mittendrin auf, überträgt der Server das Angefragte noch zu Ende, bevor er sich abmeldet
      for (const ab of Array.from({ length: Math.ceil(neue.length / BLOCK) }, (_, i) => i * BLOCK))
        yield* inUidOrder(client, neue.slice(ab, ab + BLOCK));
    },
    async ordner() {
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
    ...(zugang.schreiben ? { bearbeiten } : {}),
    async schliessen() {
      await client.logout();
    },
  };
};
