/*
 * Nachgebauter JMAP-Server für Tests des Zurücklegens (RFC 8620, 6.1 und RFC 8621, 2.5, 4.4, 4.8): hochladen, Ordner
 * anlegen, suchen, Email/import. Auf Wunsch lehnt er eine Mail ab, die er schon hat (alreadyExists).
 */
interface Mailbox {
  id: string;
  name: string;
  role: string | null;
  parentId: string | null;
}
type Mail = { blobId: string; mailboxIds: Record<string, true>; keywords: Record<string, true>; receivedAt?: string };

export function testJmapStore() {
  const state = {
    mailboxes: [
      { id: "ein", name: "Posteingang", role: "inbox", parentId: null },
      { id: "projekte", name: "Projekte", role: null, parentId: null },
      { id: "ablage", name: "Ablage", role: "trash", parentId: null },
    ] as Mailbox[],
    blobs: new Map<string, Uint8Array>(),
    mails: new Map<string, Mail>(),
    /** Eine zweite Mail mit gleichen Rohdaten lehnt der Server ab, oder schon mit gleicher Message-ID (RFC 8621, 4.8) */
    unique: false as boolean | "message-id",
    /** Fehlertyp, mit dem Email/import ablehnt */
    reject: null as string | null,
    log: [] as string[],
  };
  const add = (raw: Uint8Array, mailbox: string) => {
    const id = `m${state.mails.size + 1}`;
    state.blobs.set(`b-${id}`, raw);
    state.mails.set(id, { blobId: `b-${id}`, mailboxIds: { [mailbox]: true }, keywords: {} });
    state.log.push(id);
    return id;
  };
  const importMail = (e: Mail) => {
    if (state.reject) return { notCreated: { mail: { type: state.reject } } };
    const raw = Buffer.from(state.blobs.get(e.blobId)!);
    const messageId = (b: Uint8Array) => /^Message-ID: (\S+)/im.exec(Buffer.from(b).toString("latin1"))?.[1];
    const same = [...state.mails].find(([, m]) => {
      const other = state.blobs.get(m.blobId)!;
      return state.unique === "message-id" ? messageId(raw) === messageId(other) : raw.equals(other);
    });
    if (state.unique && same) return { notCreated: { mail: { type: "alreadyExists", existingId: same[0] } } };
    const id = `m${state.mails.size + 1}`;
    state.mails.set(id, e);
    state.log.push(id);
    return { created: { mail: { id, blobId: e.blobId } } };
  };
  const query = (f: { inMailbox: string; header?: string[]; minSize?: number; maxSize?: number }) =>
    [...state.mails]
      .filter(([, m]) => {
        const raw = Buffer.from(state.blobs.get(m.blobId)!);
        if (!m.mailboxIds[f.inMailbox]) return false;
        if (f.header) return raw.toString("latin1").includes(f.header[1]!);
        return raw.length >= (f.minSize ?? 0) && raw.length < (f.maxSize ?? Number.POSITIVE_INFINITY);
      })
      .map(([id]) => id);
  const respond = (name: string, a: Record<string, unknown>): Record<string, unknown> => {
    if (name === "Mailbox/get") return { list: state.mailboxes };
    if (name === "Mailbox/set") {
      const { folder } = a.create as { folder: Mailbox };
      state.mailboxes.push({ ...folder, id: "neu", role: null });
      return { created: { folder: { id: "neu" } } };
    }
    if (name === "Email/get")
      return {
        state: String(state.log.length),
        list: (a.ids as string[]).filter((i) => state.mails.has(i)).map((id) => ({ id, ...state.mails.get(id)! })),
      };
    if (name === "Email/query") {
      const ids = query(a.filter as Parameters<typeof query>[0]);
      return { ids: ids.slice(Number(a.position ?? 0)), total: ids.length };
    }
    if (name === "Email/changes")
      return {
        created: state.log.slice(Number(a.sinceState)),
        updated: [],
        newState: String(state.log.length),
        hasMoreChanges: false,
      };
    if (name === "Email/import") return importMail((a.emails as { mail: Mail }).mail);
    if (name === "Email/set") {
      for (const [id, patch] of Object.entries(a.update as Record<string, Record<string, unknown>>))
        for (const [path, value] of Object.entries(patch)) {
          const [field, key] = path.split("/") as ["mailboxIds" | "keywords", string];
          if (value) state.mails.get(id)![field][key] = true;
          else delete state.mails.get(id)![field][key];
        }
      return { updated: {} };
    }
    throw new Error(`unbekannt: ${name}`);
  };
  const abfragen = async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/.well-known/jmap")
      return Response.json({
        apiUrl: "/api",
        uploadUrl: "/upload/{accountId}/",
        downloadUrl: "/download/{accountId}/{blobId}/{name}?type={type}",
        primaryAccounts: { "urn:ietf:params:jmap:mail": "k1" },
      });
    if (pathname === "/upload/k1/") {
      const blobId = `u${state.blobs.size}`;
      state.blobs.set(blobId, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return Response.json({ blobId, accountId: "k1", size: state.blobs.get(blobId)!.length }, { status: 201 });
    }
    if (pathname.startsWith("/download/k1/"))
      return new Response(new Uint8Array(state.blobs.get(decodeURIComponent(pathname.split("/")[3]!))!));
    const { methodCalls } = JSON.parse(String(init.body)) as {
      methodCalls: [string, Record<string, unknown>, string][];
    };
    return Response.json({ methodResponses: methodCalls.map(([name, a, id]) => [name, respond(name, a), id]) });
  };
  return { state, add, abfragen };
}
