import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";

const crlf = (lines: string[]) => lines.join("\r\n");
const PDF = "%PDF-1.7\n% erfundene Rechnung\n";

function mail({
  id,
  subject,
  from = "rechnung@telekom.de",
  replyTo,
  references,
  attachment = false,
}: {
  id: string;
  subject: string;
  from?: string;
  replyTo?: string;
  references?: string;
  attachment?: boolean;
}) {
  const headers = [
    `From: ${from}`,
    "To: anna@example.org",
    `Subject: ${subject}`,
    "Date: Tue, 03 Nov 2026 08:12:04 +0100",
    `Message-ID: ${id}`,
  ];
  if (replyTo) headers.push(`In-Reply-To: ${replyTo}`);
  if (references) headers.push(`References: ${references}`);
  if (!attachment) return crlf([...headers, "", "Nur Text."]);
  return crlf([
    ...headers,
    'Content-Type: multipart/mixed; boundary="g"',
    "",
    "--g",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Anbei die Rechnung.",
    "--g",
    'Content-Type: application/pdf; name="Rechnung.pdf"',
    'Content-Disposition: attachment; filename="Rechnung.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(PDF).toString("base64"),
    "--g--",
    "",
  ]);
}

describe.skipIf(!testDatenbankUrl)("Mail-Import gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let cookie: string;
  const request = (path: string, init: RequestInit = {}) => t.anfrage(path, init, cookie);
  async function importArchive(content: string, name = "mail.eml") {
    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode(content)], name));
    return request("/api/mails", { method: "POST", body: form });
  }

  beforeAll(async () => {
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
  });
  afterAll(() => t?.aufraeumen());

  it("nimmt die Mail unverändert auf, ihre Angaben und jeden Anhang als eigenes Dokument", async () => {
    const raw = mail({ id: "<r-1@telekom.de>", subject: "Ihre Rechnung: November/2026", attachment: true });
    const res = await importArchive(raw);
    expect(res.status).toBe(201);
    const { neu, doppelt } = await res.json();
    expect(neu).toHaveLength(1);
    expect(doppelt).toEqual([]);

    const original = await (await request(`/api/dokumente/${neu[0]}`)).json();
    expect(original).toMatchObject({
      mimeType: "message/rfc822",
      quelle: "mail",
      dateiname: "Ihre Rechnung November 2026.eml",
      sha256: createHash("sha256").update(raw).digest("hex"),
    });
    expect(Buffer.from(await (await request(`/api/dokumente/${neu[0]}/datei`)).arrayBuffer()).toString()).toBe(raw);

    const m = await (await request(`/api/dokumente/${neu[0]}/mail`)).json();
    expect(m).toMatchObject({
      von: "rechnung@telekom.de",
      an: ["anna@example.org"],
      betreff: "Ihre Rechnung: November/2026",
      text: "Anbei die Rechnung.",
    });
    expect(m.anhaenge).toEqual([
      expect.objectContaining({ dateiname: "Rechnung.pdf", mimeType: "application/pdf", eingebettet: false }),
    ]);
    const attachment = await (await request(`/api/dokumente/${m.anhaenge[0].dokumentId}/datei`)).text();
    expect(attachment).toBe(PDF);
    expect((await (await request(`/api/dokumente/${m.anhaenge[0].dokumentId}/mail`)).json()).ausMail).toBe(neu[0]);

    for (const table of ["mails", "mail_anhaenge"])
      expect(await t.sql`select 1 from seals where table_name = ${table}`).toHaveLength(1);
    await expect(t.sql`update mails set betreff = 'anders'`).rejects.toThrow(/darf nur ergänzt werden/);
  });

  it("nimmt dieselbe Mail nicht zweimal auf", async () => {
    const raw = mail({ id: "<doppelt@x>", subject: "Zweimal" });
    const first = await (await importArchive(raw)).json();
    const second = await (await importArchive(raw)).json();
    expect(second).toEqual({ neu: [], doppelt: first.neu, anhaengeVorhanden: 0 });
  });

  it("nimmt eine Mail mit Nullzeichen in Text, Betreff und Dateiname des Anhangs auf (Postgres speichert sie nicht)", async () => {
    const raw = crlf([
      "From: a@example.org",
      "To: anna@example.org",
      "Subject: =?utf-8?Q?Null=00zeichen?=",
      "Message-ID: <null@x>",
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hallo\u0000Welt",
      "--g",
      'Content-Type: application/pdf; name="=?utf-8?Q?a=00b.pdf?="',
      'Content-Disposition: attachment; filename="=?utf-8?Q?a=00b.pdf?="',
      "",
      "PDF",
      "--g--",
      "",
    ]);
    const res = await importArchive(raw);
    expect(res.status).toBe(201);
    const { neu } = await res.json();
    const m = await (await request(`/api/dokumente/${neu[0]}/mail`)).json();
    expect(m).toMatchObject({ betreff: "Nullzeichen", text: "HalloWelt" });
    expect(m.anhaenge).toEqual([expect.objectContaining({ dateiname: "ab.pdf" })]);
    expect(Buffer.from(await (await request(`/api/dokumente/${neu[0]}/datei`)).arrayBuffer()).toString()).toBe(raw);
  });

  it("teilt ein MBOX-Archiv und hält eine Unterhaltung über die Message-IDs zusammen", async () => {
    const a = mail({ id: "<frage@kunde.de>", from: "kunde@kunde.de", subject: "Angebot?" });
    const b = mail({
      id: "<antwort@firma.de>",
      from: "anna@example.org",
      subject: "Re: Angebot?",
      replyTo: "<frage@kunde.de>",
      references: "<frage@kunde.de>",
    });
    const mbox = `From kunde@kunde.de Mon Nov  2 10:00:00 2026\n${a}\n\nFrom anna@example.org Mon Nov  2 11:00:00 2026\n${b}\n`;
    const { neu } = await (await importArchive(mbox, "archiv.mbox")).json();
    expect(neu).toHaveLength(2);
    const m = await (await request(`/api/dokumente/${neu[0]}/mail`)).json();
    expect(m.unterhaltung.map((u: { betreff: string }) => u.betreff).sort()).toEqual(["Angebot?", "Re: Angebot?"]);
  });

  it("schlägt per Regel eine Art vor, auch für den Anhang", async () => {
    const rule = await request("/api/regeln", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Telekom-Rechnungen",
        wenn: { domain: "telekom.de", anhangTyp: "application/pdf" },
        dann: "beleg",
      }),
    });
    expect(rule.status).toBe(201);
    const { neu } = await (
      await importArchive(mail({ id: "<r-2@telekom.de>", subject: "Rechnung Dezember", attachment: true }))
    ).json();
    expect((await (await request(`/api/dokumente/${neu[0]}/vorschlag`)).json()).vorschlag).toMatchObject({
      art: "beleg",
      regel: { name: "Telekom-Rechnungen" },
    });
    const m = await (await request(`/api/dokumente/${neu[0]}/mail`)).json();
    expect((await (await request(`/api/dokumente/${m.anhaenge[0].dokumentId}/vorschlag`)).json()).vorschlag?.art).toBe(
      "beleg",
    );

    const { id } = await rule.json();
    await request(`/api/regeln/${id}/deaktivieren`, { method: "POST" });
    expect((await (await request(`/api/dokumente/${neu[0]}/vorschlag`)).json()).vorschlag).toBeNull();
    expect(
      (
        await request("/api/regeln", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "leer", wenn: {}, dann: "frei" }),
        })
      ).status,
    ).toBe(400);
  });

  it("hat nach allem eine intakte Kette", async () => {
    expect(await (await request("/api/pruefung")).json()).toMatchObject({ ok: true, befunde: [] });
  });
});
