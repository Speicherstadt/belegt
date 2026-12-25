const roh = (n: number) =>
  new TextEncoder().encode(
    [
      `From: kunde@kunde.de`,
      "To: anna@example.org",
      `Subject: JMAP ${n}`,
      `Message-ID: <jmap-${n}@kunde.de>`,
      "",
      `Text ${n}`,
    ].join("\r\n"),
  );

/** Was der Server gespeichert hat, wie er sich verhält und was bei ihm ankam */
const neuerZustand = () => ({
  /** Adressen, an die Zugangsdaten gingen */
  mitZugang: [] as string[],
  /** Liefert Email/get einmal einen Fehler statt der Mails */
  getFehler: false,
  stand: 1,
  mails: new Map<string, { blob: Uint8Array; ordner: string }>(),
  // Änderungen je Stand: welche IDs angelegt oder verschoben wurden
  log: [] as { stand: number; id: string; art: "created" | "updated" }[],
  keineAenderungen: false,
  aufrufe: [] as string[],
  /** Diese Mails gibt der Server nicht heraus */
  kaputt: new Set<string>(),
  /** Diese Mails lehnt der Server beim Herunterladen mit diesem Status ab */
  abgelehnt: new Map<string, number>(),
  /** Vor jeder ausgelieferten Mail und jeder Seite der Liste */
  vorher: undefined as ((anfrage: { mail?: string; position?: number }) => unknown) | undefined,
  auth: "" as string,
});

/** Nachgebauter JMAP-Server (RFC 8620/8621) mit den Methoden, die Belegt nutzt */
export function jmapServer({
  sitzung = {},
  hoechstens = Number.POSITIVE_INFINITY,
}: {
  /** Ersetzt Angaben der Sitzung, etwa apiUrl */
  sitzung?: Record<string, unknown>;
  /** Größte Seite, die der Server bei Email/query liefert (RFC 8620, 5.5: er darf limit kürzen) */
  hoechstens?: number;
} = {}) {
  const zustand = neuerZustand();
  const anlegen = (id: string, n: number, ordner = "posteingang") => {
    zustand.mails.set(id, { blob: roh(n), ordner });
    zustand.log.push({ stand: ++zustand.stand, id, art: "created" });
  };
  const verschieben = (id: string, ordner: string) => {
    zustand.mails.get(id)!.ordner = ordner;
    zustand.log.push({ stand: ++zustand.stand, id, art: "updated" });
  };
  const json = (daten: unknown) =>
    new Response(JSON.stringify(daten), { headers: { "content-type": "application/json" } });
  const abfragen = async (url: string, init: RequestInit) => {
    zustand.auth = (init.headers as Record<string, string>).authorization ?? "";
    if (zustand.auth) zustand.mitZugang.push(url);
    if (zustand.auth !== `Basic ${Buffer.from("anna:geheim").toString("base64")}`)
      return new Response(null, { status: 401 });
    const u = new URL(url);
    if (u.pathname === "/.well-known/jmap")
      return json({
        apiUrl: "/jmap/api",
        downloadUrl: "/jmap/download/{accountId}/{blobId}/{name}?type={type}",
        primaryAccounts: { "urn:ietf:params:jmap:mail": "konto1" },
        ...sitzung,
      });
    if (u.pathname.startsWith("/jmap/download/konto1/")) {
      const id = decodeURIComponent(u.pathname.split("/")[4]!);
      await zustand.vorher?.({ mail: id });
      if (zustand.kaputt.has(id)) return new Response(null, { status: 500 });
      if (zustand.abgelehnt.has(id)) return new Response(null, { status: zustand.abgelehnt.get(id) });
      const mail = zustand.mails.get(id);
      return mail ? new Response(new Uint8Array(mail.blob)) : new Response(null, { status: 404 });
    }
    const { methodCalls } = JSON.parse(String(init.body)) as {
      methodCalls: [string, Record<string, unknown>, string][];
    };
    return json({
      methodResponses: methodCalls.map(([name, a, id]) => {
        zustand.aufrufe.push(name);
        if (name === "Mailbox/get")
          return [
            name,
            {
              list: [
                { id: "posteingang", name: "Posteingang", role: "inbox" },
                { id: "spam", name: "Spam", role: "junk" },
              ],
            },
            id,
          ];
        if (name === "Email/get" && zustand.getFehler && (a.ids as string[]).length) {
          zustand.getFehler = false;
          return ["error", { type: "requestTooLarge" }, id];
        }
        if (name === "Email/get") {
          const ids = a.ids as string[];
          return [
            name,
            {
              state: String(zustand.stand),
              list: ids
                .filter((i) => zustand.mails.has(i))
                .map((i) => ({ id: i, blobId: i, mailboxIds: { [zustand.mails.get(i)!.ordner]: true } })),
            },
            id,
          ];
        }
        if (name === "Email/query") {
          zustand.vorher?.({ position: a.position as number });
          const alle = [...zustand.mails]
            .filter(([, m]) => m.ordner === (a.filter as { inMailbox: string }).inMailbox)
            .map(([i]) => i);
          const limit = Math.min(a.limit as number, hoechstens);
          const position = a.position as number;
          return [name, { ids: alle.slice(position, position + limit), position, limit, total: alle.length }, id];
        }
        if (name === "Email/changes") {
          if (zustand.keineAenderungen) return ["error", { type: "cannotCalculateChanges" }, id];
          const seit = Number(a.sinceState);
          const neu = zustand.log.filter((l) => l.stand > seit);
          return [
            name,
            {
              created: neu.filter((l) => l.art === "created").map((l) => l.id),
              updated: neu.filter((l) => l.art === "updated").map((l) => l.id),
              newState: String(zustand.stand),
              hasMoreChanges: false,
            },
            id,
          ];
        }
        return ["error", { type: "unknownMethod" }, id];
      }),
    });
  };
  const loeschen = (id: string) => {
    zustand.mails.delete(id);
    zustand.stand++;
  };
  return { zustand, anlegen, verschieben, loeschen, abfragen };
}
