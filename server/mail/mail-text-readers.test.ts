import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAiSuggestions } from "../ai/suggestions.ts";
import { exportZ3 } from "../export/z3.ts";
import { textFor } from "../matching/attributes.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen } from "../test-zugaenge.ts";
import { workflowsAusfuehren } from "../workflows/ausfuehren.ts";
import { asLegacyMail } from "./test-mail-text.ts";

/*
 * Eine Mail mit getrenntem Text (mail_texts) und eine aus dem Bestand (Text in mails.text) liefern auf jedem Weg dasselbe;
 * die beiden unterscheiden sich nur in ihrer Message-ID.
 */
describe.skipIf(!testDatenbankUrl)("Text alter und neuer Mails", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let token: string;
  const mails: Record<"new" | "legacy", string> = { new: "", legacy: "" };
  const BODY = "Guten Tag,\r\n\r\nder Bläuling flog über die Wiese am Hang.";
  const TEXT = BODY.replaceAll("\r\n", "\n");

  const post = (path: string, body: object) =>
    t.anfrage(
      path,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      owner,
    );
  const add = async (messageId: string) => {
    const head = ["From: a@x.org", "To: b@x.org", "Subject: Wiese", `Message-ID: <${messageId}@x.org>`];
    const form = new FormData();
    form.append(
      "datei",
      new File([[...head, "Content-Type: text/plain; charset=utf-8", "", BODY, ""].join("\r\n")], "m.eml"),
    );
    const res = await t.anfrage("/api/mails", { method: "POST", body: form }, owner);
    return ((await res.json()) as { neu: string[] }).neu[0]!;
  };
  const both = async <T>(read: (id: string) => Promise<T>) =>
    [await read(mails.new), await read(mails.legacy)] as const;

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    token = await tokenAnlegen(t, owner, "lesen");
    const tag = (await (await post("/api/tags", { name: "Falter" })).json()) as { id: string };
    const workflow = {
      name: "Falter",
      ausloeser: "eingang",
      bedingungen: { textEnthaelt: "bläuling" },
      aktionen: [{ art: "tagsHinzu", tags: [tag.id] }],
    };
    expect((await post("/api/workflows", workflow)).status).toBe(201);
    mails.new = await add("neu");
    mails.legacy = await asLegacyMail(t.sql, () => add("alt"));
    const stored = await t.sql`select m.text is null as separate from mails m order by m.message_id desc`;
    expect(stored.map((r) => r.separate)).toEqual([true, false]);
  });
  afterAll(() => t?.aufraeumen());

  it("Anzeige und MCP", async () => {
    const shown = await both(async (id) => (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json());
    for (const mail of shown) expect(mail.text.trim()).toBe(TEXT);
    const call = (id: string) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "dokument_text", arguments: { id } },
    });
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const answers = await both(async (id) =>
      (await t.anfrage("/api/mcp", { method: "POST", headers, body: JSON.stringify(call(id)) })).text(),
    );
    expect(answers[0]).toContain("Bläuling");
    expect(answers[0]).toBe(answers[1]);
  });

  it("Suche und Ausschnitt", async () => {
    const res = await t.anfrage("/api/dokumente?suche=Bläuling", {}, owner);
    const found = (await res.json()) as { id: string; ausschnitt: string }[];
    expect(found.map((d) => d.id).sort()).toEqual([mails.new, mails.legacy].sort());
    expect(found[0]!.ausschnitt).toContain("Bläuling");
    expect(found[0]!.ausschnitt).toBe(found[1]!.ausschnitt);
  });

  it("Vorschläge aus Regeln und vom Sprachmodell", async () => {
    const texts = await both((id) => textFor(t.db, id));
    expect(texts[0]).toContain("Bläuling");
    expect(texts[0]).toBe(texts[1]);
    const prompts: string[] = [];
    const answer = { art: "frei", entstanden: null, titel: "T", korrespondent: null, begruendung: "B" };
    await createAiSuggestions(
      t.db,
      { url: "http://ollama:11434", modell: "test" },
      {
        abfragen: async (_url, init) => {
          prompts.push(JSON.parse(String(init.body)).messages.at(-1).content);
          return Response.json({ message: { role: "assistant", content: JSON.stringify(answer) } });
        },
      },
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Bläuling");
    expect(prompts[0]).toBe(prompts[1]);
  });

  it("Bedingung eines Workflows", async () => {
    expect(await workflowsAusfuehren(t.db, { ocr: false })).toMatchObject({ ausgefuehrt: 2, fehler: 0 });
  });

  it("Datenträger (Z3): gleiche Zeilen und Originale, im Protokoll statt des Textes seine Prüfsumme", async () => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const stream = await exportZ3(t, { von: today, bis: today });
    const zip = unzipSync(new Uint8Array(await new Response(stream).arrayBuffer()));
    const line = (file: string, id: string) =>
      strFromU8(zip[file]!)
        .split("\r\n")
        .find((l) => l.includes(id) && (file !== "protokoll.csv" || l.includes(";mails;")))!;
    const rows = await both(async (id) =>
      line("mails.csv", id)
        .replace(id, "")
        .replace(/<(neu|alt)@/, "<"),
    );
    expect(rows[0]).toBe(rows[1]);
    for (const id of Object.values(mails)) expect(strFromU8(zip[`dokumente/${id}/Wiese.eml`]!)).toContain("Bläuling");
    expect(line("protokoll.csv", mails.legacy)).toContain("Bläuling");
    expect(line("protokoll.csv", mails.new)).not.toContain("Bläuling");
    expect(line("protokoll.csv", mails.new)).toMatch(/text_sha256[":\s]+[0-9a-f]{64}/);
  });
});
