import { once } from "node:events";
import net from "node:net";
import { imapOptions } from "@speicherstadt/mail/imap";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import { imapStore } from "./mailbox-store.ts";

/*
 * Ablegen mit echtem imapflow gegen einen lokalen IMAP-Server (RFC 9051), der so viel kann, wie Belegt dafür braucht:
 * Was über die Leitung geht, ist Byte für Byte die Mail, und ein Server ohne ALREADYEXISTS stört nicht.
 */
interface Server {
  port: number;
  folders: Map<string, Buffer[]>;
  /** Befehle ohne ihre Literale */
  commands: string[];
  close(): void;
}

const quoted = (line: string) => /"([^"]*)"|\s(INBOX)/.exec(line)?.slice(1).find(Boolean) ?? "";

async function imapServer({
  capabilities = "UIDPLUS",
  prefix = "",
  rejectAppend = "",
  alsoArrives = "",
} = {}): Promise<Server> {
  const folders = new Map<string, Buffer[]>([["INBOX", []]]);
  const commands: string[] = [];
  const sockets = new Set<net.Socket>();
  const answer = (selected: { name: string }, line: string, literal: Buffer | null): (string | Buffer)[] => {
    const [tag, first = "", second = ""] = line.split(" ") as [string, string, string];
    const name = first.toUpperCase() === "UID" ? second.toUpperCase() : first.toUpperCase();
    const ok = `${tag} OK fertig\r\n`;
    const mails = folders.get(selected.name) ?? [];
    if (name === "CAPABILITY") return [`* CAPABILITY IMAP4rev1 NAMESPACE ${capabilities}\r\n`, ok];
    if (name === "NAMESPACE") return [`* NAMESPACE (("${prefix}" ".")) NIL NIL\r\n`, ok];
    if (name === "LIST") return [...[...folders.keys()].map((f) => `* LIST () "." "${f}"\r\n`), ok];
    if (name === "CREATE") {
      // Wie mancher Server ohne Code: „NO Mailbox exists“
      if (folders.has(quoted(line))) return [`${tag} NO Mailbox exists\r\n`];
      folders.set(quoted(line), []);
      return [ok];
    }
    if (name === "SELECT") {
      selected.name = quoted(line);
      return [
        `* ${folders.get(selected.name)!.length} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n`,
        `${tag} OK [READ-WRITE] fertig\r\n`,
      ];
    }
    if (name === "APPEND") {
      if (rejectAppend) return [`${tag} NO ${rejectAppend}\r\n`];
      const target = folders.get(quoted(line))!;
      target.push(literal!);
      const own = target.length;
      if (alsoArrives) target.push(Buffer.from(alsoArrives));
      const exists = `* ${target.length} EXISTS\r\n`;
      return capabilities.includes("UIDPLUS") ? [exists, `${tag} OK [APPENDUID 7 ${own}] fertig\r\n`] : [exists, ok];
    }
    if (name === "SEARCH") {
      const id = /HEADER MESSAGE-ID "?([^"\s]+)"?/i.exec(line)?.[1];
      const [larger, smaller] = [/LARGER (\d+)/i, /SMALLER (\d+)/i].map((r) => Number(r.exec(line)?.[1]));
      const position = Number(/SEARCH (\d+)$/i.exec(line)?.[1]);
      const found = mails.flatMap((m, i) =>
        (id ? m.includes(id) : position ? position === i + 1 : m.length > larger! && m.length < smaller!)
          ? [i + 1]
          : [],
      );
      return [`* SEARCH ${found.join(" ")}\r\n`, ok];
    }
    if (name === "FETCH") {
      const uid = Number(line.split(" ")[3]);
      const mail = mails[uid - 1];
      return mail ? [`* ${uid} FETCH (UID ${uid} BODY[] {${mail.length}}\r\n`, mail, ")\r\n", ok] : [ok];
    }
    return [ok];
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    const selected = { name: "INBOX" };
    const send = (parts: (string | Buffer)[]) =>
      socket.write(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))));
    let rest = Buffer.alloc(0);
    let pending: { line: string; size: number } | null = null;
    const next = (): boolean => {
      if (pending) {
        if (rest.length < pending.size + 2) return false;
        const literal = Buffer.from(rest.subarray(0, pending.size));
        rest = rest.subarray(pending.size + 2);
        commands.push(pending.line);
        send(answer(selected, pending.line, literal));
        pending = null;
        return true;
      }
      const end = rest.indexOf("\r\n");
      if (end < 0) return false;
      const line = rest.subarray(0, end).toString("latin1");
      rest = rest.subarray(end + 2);
      const size = /\{(\d+)\+?\}$/.exec(line);
      if (size) {
        pending = { line: line.slice(0, size.index), size: Number(size[1]) };
        socket.write("+ weiter\r\n");
        return true;
      }
      commands.push(line);
      send(answer(selected, line, null));
      return true;
    };
    socket.on("data", (chunk: Buffer) => {
      rest = Buffer.concat([rest, chunk]);
      while (next());
    });
    socket.write("* OK bereit\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as net.AddressInfo).port,
    folders,
    commands,
    close() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

describe("Mail über IMAP ablegen", () => {
  const open: { server?: Server; client?: ImapFlow } = {};
  afterEach(() => {
    open.client?.close();
    open.server?.close();
  });
  async function connect(options?: Parameters<typeof imapServer>[0]) {
    open.server = await imapServer(options);
    open.client = new ImapFlow(
      imapOptions({ host: "127.0.0.1", port: open.server.port, security: "none", user: "anna", password: "geheim" }),
    );
    await open.client.connect();
    return { store: imapStore(open.client), server: open.server };
  }
  // 8bit, Leerzeichen am Zeilenende, eine Zeile nur mit Punkt und kein Umbruch am Schluss
  const raw = Buffer.from(
    "From: a@example.org\r\nMessage-ID: <x1@example.org>\r\nSubject: \xfc\r\n\r\nGr\xfc\xdfe  \r\n.\r\nEnde",
    "latin1",
  );

  it("legt sie Byte für Byte und als gelesen mit ihrem Datum ab und findet sie wieder", async () => {
    const { store, server } = await connect();
    const path = await store.ensureFolder("Aus dem Archiv");
    expect(path).toBe("Aus dem Archiv");
    expect(await store.open(path)).toEqual({ uidValidity: 7 });
    const uid = await store.append(new Uint8Array(raw), new Date("2026-11-03T07:12:04Z"));
    expect(uid).toBe(1);
    expect(server.folders.get(path)![0]!.equals(raw)).toBe(true);
    expect(server.commands.find((c) => / APPEND /.test(c))).toMatch(/\(\\Seen\) " ?3-Nov-2026 \d\d:\d\d:04 /);
    expect(Buffer.from((await store.load(uid!))!).equals(raw)).toBe(true);
    expect(await store.find({ messageId: "<x1@example.org>", size: raw.length })).toEqual([1]);
    expect(await store.find({ messageId: "<x2@example.org>", size: raw.length })).toEqual([]);
    expect(await store.find({ messageId: null, size: raw.length })).toEqual([1]);
    expect(await store.find({ messageId: null, size: raw.length + 1 })).toEqual([]);
    expect(await store.load(5)).toBeNull();
  });

  it("nimmt den Ordner, den es schon gibt, auch unter dem Präfix des Servers", async () => {
    const { store, server } = await connect({ prefix: "INBOX." });
    expect(await store.ensureFolder("Aus dem Archiv")).toBe("INBOX.Aus dem Archiv");
    expect(await store.ensureFolder("Aus dem Archiv")).toBe("INBOX.Aus dem Archiv");
    expect([...server.folders.keys()]).toEqual(["INBOX", "INBOX.Aus dem Archiv"]);
  });

  it("nimmt einen Ordner in anderer Schreibweise, statt einen zweiten anzulegen", async () => {
    const { store, server } = await connect({ prefix: "Mail." });
    server.folders.set("Mail.aus dem archiv", []);
    expect(await store.ensureFolder("Aus dem Archiv")).toBe("Mail.aus dem archiv");
    server.folders.set("Mail.Aus dem Archiv", []);
    expect(await store.ensureFolder("Aus dem Archiv")).toBe("Mail.Aus dem Archiv");
  });

  it("kennt die UID auch ohne UIDPLUS", async () => {
    const { store } = await connect({ capabilities: "" });
    await store.open("INBOX");
    expect(await store.append(new Uint8Array(raw), null)).toBe(1);
  });

  it.each(["UIDPLUS", ""])(
    "nennt nie die UID einer Mail, die zugleich eintrifft (Server kann: %s)",
    async (capabilities) => {
      const { store } = await connect({ capabilities, alsoArrives: "Message-ID: <fremd@example.org>\r\n\r\nfremd" });
      await store.open("INBOX");
      expect(await store.append(new Uint8Array(raw), null)).toBe(1);
    },
  );

  it("wirft mit dem Grund des Servers, wenn er ablehnt", async () => {
    const { store, server } = await connect({ rejectAppend: "[OVERQUOTA] voll" });
    await store.open("INBOX");
    await expect(store.append(new Uint8Array(raw), null)).rejects.toMatchObject({ serverResponseCode: "OVERQUOTA" });
    expect(server.folders.get("INBOX")).toEqual([]);
  });
});
