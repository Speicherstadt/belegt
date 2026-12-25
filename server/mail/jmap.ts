import type { Ordner, Zugang } from "./abruf.ts";
import { isTrashFolderName } from "./trash-folders.ts";

/**
 * Verbindung über JMAP (RFC 8620, RFC 8621), etwa zu Stalwart, mit Basic (Benutzer und Passwort). Den Abruf macht
 * jmap-source.ts. Geschrieben wird nur für die Aktionen nach dem Abholen (jmapBearbeiten) und beim Zurücklegen einer
 * Mail (jmap-store.ts).
 */

const MAIL = "urn:ietf:params:jmap:mail";
const KERN = "urn:ietf:params:jmap:core";
/** Antwortet der Server so lange nicht zu Ende, bricht die Anfrage ab; sonst warteten alle übrigen Postfächer mit */
const TIMEOUT_MS = 30_000;
/** Für den Inhalt: Eine Mail kann Dutzende MB groß sein */
const CONTENT_TIMEOUT_MS = 120_000;

/** Fehler des Servers: status bei einer HTTP-Antwort, typ, wenn er einen Aufruf ablehnt (RFC 8620, 3.6.2) */
export type JmapError = Error & { status?: number; typ?: string };

export type Abfragen = (url: string, init: RequestInit) => Promise<Response>;

interface Sitzung {
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  primaryAccounts: Record<string, string>;
}

type Aufruf = [string, Record<string, unknown>, string];
interface Mailbox {
  id: string;
  name: string;
  role: string | null;
  parentId?: string | null;
}

/** Sitzung, Konto und Aufrufe an den eingetragenen Server; Zugangsdaten gehen an keinen anderen Host */
export async function verbinden(zugang: Zugang, abfragen: Abfragen) {
  const basis = `${zugang.tls ? "https" : "http"}://${zugang.host}:${zugang.port}`;
  const kopf = {
    authorization: `Basic ${Buffer.from(`${zugang.benutzer}:${zugang.passwort}`).toString("base64")}`,
  };
  const herkunft = new URL(basis).origin;
  // Zugangsdaten gehen nur an den eingetragenen Server: Eine Sitzung, die auf einen anderen Host zeigt, wird abgelehnt
  const holen = async (adresse: string, init: RequestInit = {}, zeit = TIMEOUT_MS) => {
    const url = new URL(adresse, basis);
    if (url.origin !== herkunft) throw new Error(`JMAP: Adresse auf fremdem Host ${url.host} abgelehnt`);
    const res = await abfragen(url.toString(), {
      ...init,
      headers: { ...kopf, ...(init.headers ?? {}) },
      redirect: "error",
      signal: AbortSignal.timeout(zeit),
    });
    if (!res.ok) throw Object.assign(new Error(`JMAP: Antwort ${res.status}`), { status: res.status });
    return res;
  };
  const sitzung = (await (await holen(`${basis}/.well-known/jmap`)).json()) as Sitzung;
  const konto = sitzung.primaryAccounts?.[MAIL];
  if (!konto) throw new Error("JMAP: kein Konto für Mail");

  async function aufrufen(aufrufe: Aufruf[]): Promise<Record<string, Record<string, unknown>>> {
    const res = await holen(sitzung.apiUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ using: [KERN, MAIL], methodCalls: aufrufe }),
    });
    const { methodResponses } = (await res.json()) as { methodResponses: [string, Record<string, unknown>, string][] };
    const antworten: Record<string, Record<string, unknown>> = {};
    for (const [name, inhalt, id] of methodResponses) {
      // Ein Methodenfehler bricht ab, damit der Stand nicht über Mails hinweg vorrückt, die nie geholt wurden
      if (name === "error")
        throw Object.assign(new Error(`JMAP: ${String(inhalt.type ?? "Fehler")}`), { typ: inhalt.type });
      antworten[id] = inhalt;
    }
    return antworten;
  }

  async function mailboxen(): Promise<Mailbox[]> {
    const { a } = await aufrufen([
      ["Mailbox/get", { accountId: konto, properties: ["name", "role", "parentId"] }, "a"],
    ]);
    return (a?.list as Mailbox[] | undefined) ?? [];
  }

  /** Ordner nach Name oder Rolle (INBOX ist die Rolle inbox) */
  const finden = (liste: Mailbox[], name: string) =>
    liste.find((m) => m.name === name || m.role === name.toLowerCase());

  async function laden(blobId: string) {
    const url = sitzung.downloadUrl
      .replace("{accountId}", encodeURIComponent(konto!))
      .replace("{blobId}", encodeURIComponent(blobId))
      .replace("{type}", encodeURIComponent("message/rfc822"))
      .replace("{name}", "mail.eml");
    return new Uint8Array(await (await holen(url, {}, CONTENT_TIMEOUT_MS)).arrayBuffer());
  }

  async function hochladen(roh: Uint8Array): Promise<string> {
    const url = sitzung.uploadUrl.replace("{accountId}", encodeURIComponent(konto!));
    const init = { method: "POST", headers: { "content-type": "message/rfc822" }, body: new Uint8Array(roh) };
    const res = await holen(url, init, CONTENT_TIMEOUT_MS);
    return ((await res.json()) as { blobId: string }).blobId;
  }

  return { konto, aufrufen, mailboxen, finden, laden, hochladen };
}

/** Pfad einer Mailbox aus den Namen ihrer Eltern; Namen sind nur unter Geschwistern eindeutig (RFC 8621, 2) */
function pfadVon(liste: Mailbox[], m: Mailbox): string {
  const teile = [m.name];
  const gesehen = new Set([m.id]);
  for (let p = liste.find((x) => x.id === m.parentId); p && !gesehen.has(p.id); ) {
    gesehen.add(p.id);
    teile.unshift(p.name);
    const eltern = p.parentId;
    p = liste.find((x) => x.id === eltern);
  }
  return teile.join("/");
}

export const folderOf =
  (liste: Mailbox[]) =>
  (m: Mailbox): Ordner => ({
    id: m.id,
    pfad: pfadVon(liste, m),
    papierkorb: m.role === "trash" || isTrashFolderName(m.name),
  });

/** Alle Ordner des Kontos mit Mailbox-ID und Pfad */
export async function jmapOrdner(zugang: Zugang, abfragen: Abfragen = fetch): Promise<Ordner[]> {
  const liste = await (await verbinden(zugang, abfragen)).mailboxen();
  return liste.map(folderOf(liste));
}

/** Prüft vor dem Speichern: Sitzung und Ordnerliste, und ob es den Ordner gibt (wie der Abruf ihn findet) */
export async function jmapPruefen(zugang: Zugang, abfragen: Abfragen = fetch): Promise<boolean> {
  const { mailboxen, finden } = await verbinden(zugang, abfragen);
  return Boolean(finden(await mailboxen(), zugang.ordner));
}

/**
 * Aktionen an Mails eines Ordners über Email/set (RFC 8621, 4.6): Schlüsselwörter $seen und $flagged setzen, den Ordner
 * in mailboxIds tauschen (andere Ordner der Mail bleiben); Löschen nimmt die Mail aus dem abgeholten Ordner und nur,
 * wenn sie in keinem anderen liegt, destroy. Jede Aktion wirft, wenn der Server sie ablehnt (notUpdated,
 * notDestroyed); mit dem Typ notFound, wenn es die Mail nicht mehr gibt.
 */
export async function jmapBearbeiten(zugang: Zugang, abfragen: Abfragen = fetch) {
  const { konto, aufrufen, mailboxen, finden, laden } = await verbinden(zugang, abfragen);
  const liste = await mailboxen();
  const quelle = finden(liste, zugang.ordner);
  if (!quelle) throw new Error(`JMAP: Ordner ${zugang.ordner} nicht gefunden`);

  /** Die Mail, wenn es sie gibt und sie noch im Ordner liegt */
  async function imOrdner(id: string) {
    const { g } = await aufrufen([
      ["Email/get", { accountId: konto, ids: [id], properties: ["blobId", "mailboxIds"] }, "g"],
    ]);
    const e = (g?.list as { id: string; blobId: string; mailboxIds: Record<string, boolean> }[] | undefined)?.find(
      (x) => x.id === id,
    );
    return e?.mailboxIds?.[quelle!.id] ? e : null;
  }

  async function setzen(antrag: Record<string, unknown>, id: string, feld: "notUpdated" | "notDestroyed") {
    const { s } = await aufrufen([["Email/set", { accountId: konto, ...antrag }, "s"]]);
    const abgelehnt = (s?.[feld] as Record<string, { type?: string; description?: string }> | undefined)?.[id];
    if (abgelehnt)
      throw Object.assign(new Error(`JMAP: ${abgelehnt.type ?? "abgelehnt"}`), { typ: abgelehnt.type ?? null });
  }
  const aendern = (id: string, patch: Record<string, unknown>) => setzen({ update: { [id]: patch } }, id, "notUpdated");

  return {
    /** Der Zielordner über die Mailbox-ID, null, wenn es ihn nicht gibt */
    ziel: (id: string) => {
      const m = liste.find((x) => x.id === id);
      return m ? folderOf(liste)(m) : null;
    },
    gibtEs: async (id: string) => Boolean(await imOrdner(id)),
    roh: async (id: string) => {
      const e = await imOrdner(id);
      return e ? laden(e.blobId) : null;
    },
    schluesselwort: (id: string, wort: "$seen" | "$flagged") => aendern(id, { [`keywords/${wort}`]: true }),
    verschieben: (id: string, zielId: string) =>
      aendern(id, { [`mailboxIds/${quelle.id}`]: null, [`mailboxIds/${zielId}`]: true }),
    // Liegt die Mail auch in anderen Ordnern (Labels), nimmt Belegt sie nur aus dem abgeholten; destroy träfe sie
    // überall. Liegt sie nur hier, geht das nicht (eine Email gehört zu mindestens einer Mailbox, RFC 8621, 4.1.1):
    // dann destroy
    loeschen: async (id: string) => {
      const e = await imOrdner(id);
      if (!e) throw Object.assign(new Error("JMAP: notFound"), { typ: "notFound" });
      const andere = Object.keys(e.mailboxIds).filter((m) => m !== quelle.id && e.mailboxIds[m]);
      if (andere.length) await aendern(id, { [`mailboxIds/${quelle.id}`]: null });
      else await setzen({ destroy: [id] }, id, "notDestroyed");
    },
  };
}
