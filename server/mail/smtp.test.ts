import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { smtpServer } from "./smtp.ts";

describe.skipIf(!testDatenbankUrl)("SMTP-Journal gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let server: ReturnType<typeof smtpServer>;
  let port: number;
  let writeToken: { id: string; klartext: string };
  let readToken: string;

  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const rawMail = (subject: string) =>
    [
      "From: Lieferant <rechnung@lieferant.example>",
      "To: archiv@belegt.example",
      `Subject: ${subject}`,
      `Message-ID: <${subject.replace(/\W/g, "")}@lieferant.example>`,
      "Date: Mon, 2 Nov 2026 09:00:00 +0100",
      "",
      "Anbei die Rechnung.",
      ".Zeile mit Punkt am Anfang",
      "",
    ].join("\r\n");

  function send(password: string | null, subject: string, recipient = "archiv@belegt.example") {
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      secure: false,
      ignoreTLS: true,
      ...(password ? { auth: { user: "journal", pass: password } } : {}),
    });
    return transport.sendMail({
      envelope: { from: "rechnung@lieferant.example", to: [recipient] },
      raw: rawMail(subject),
    });
  }

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const token = async (name: string, permission: string) =>
      (await (await t.anfrage("/api/tokens", json({ name, recht: permission }), owner)).json()) as {
        id: string;
        klartext: string;
      };
    writeToken = await token("Stalwart", "schreiben");
    readToken = (await token("Nur lesen", "lesen")).klartext;
    server = smtpServer(t, { recipients: ["archiv@belegt.example"] });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    port = (server.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((ok) => server?.close(ok));
    await t?.aufraeumen();
  });

  it("archiviert eine Mail Byte für Byte, mit dem Token als Akteur, und eine zweite gleiche einmal", async () => {
    const info = await send(writeToken.klartext, "Rechnung November");
    expect(info.response).toMatch(/^250 .*Archiviert [0-9a-f-]{36}$/);
    const id = info.response.split(" ").pop()!;

    const file = new Uint8Array(await (await t.anfrage(`/api/dokumente/${id}/datei`, {}, owner)).arrayBuffer());
    expect(new TextDecoder().decode(file)).toBe(rawMail("Rechnung November"));
    const mail = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
    expect(mail).toMatchObject({ betreff: "Rechnung November", von: "rechnung@lieferant.example" });
    const [entry] = await t.sql`select actor from audit_log where table_name = 'dokumente' and row_id = ${id}`;
    expect(entry!.actor).toBe("token:Stalwart");

    expect((await send(writeToken.klartext, "Rechnung November")).response).toMatch(/Schon archiviert/);
  });

  it("verlangt ein Token mit dem Recht schreiben und lehnt fremde Empfänger ab", async () => {
    await expect(send(null, "ohne Anmeldung")).rejects.toMatchObject({ responseCode: 530 });
    await expect(send(readToken, "nur lesen")).rejects.toMatchObject({ responseCode: 535 });
    await expect(send("belegt_falsch", "falsch")).rejects.toMatchObject({ responseCode: 535 });
    await expect(send(writeToken.klartext, "fremd", "jemand@anders.example")).rejects.toMatchObject({
      responseCode: 550,
    });
    const [{ anzahl }] = (await t.sql`select count(*)::int as anzahl from mails`) as unknown as [{ anzahl: number }];
    expect(anzahl).toBe(1);
  });

  it("archiviert eine Mail, deren Datum Postgres nicht speichern kann, statt sie ewig mit 451 abzuweisen", async () => {
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      secure: false,
      ignoreTLS: true,
      auth: { user: "journal", pass: writeToken.klartext },
    });
    const raw = rawMail("Datum im Jahr 10000").replace("Mon, 2 Nov 2026", "Mon, 2 Nov 10000");
    const info = await transport.sendMail({
      envelope: { from: "rechnung@lieferant.example", to: ["archiv@belegt.example"] },
      raw,
    });
    expect(info.response).toMatch(/Archiviert/);
    const id = info.response.split(" ").pop()!;
    const mail = await (await t.anfrage(`/api/dokumente/${id}/mail`, {}, owner)).json();
    expect(mail).toMatchObject({ betreff: "Datum im Jahr 10000", gesendetAm: null });
  });

  it("antwortet in ASCII (RFC 5321, 2.4)", async () => {
    const responses = await Promise.all([
      send(readToken, "nur lesen").catch((e: { response: string }) => e.response),
      send(writeToken.klartext, "fremd", "jemand@anders.example").catch((e: { response: string }) => e.response),
    ]);
    for (const a of responses) expect(a).toMatch(/^[\x20-\x7e]+$/);
  });

  it("nimmt nach dem Widerruf des Tokens nichts mehr an", async () => {
    await t.anfrage(`/api/tokens/${writeToken.id}/widerrufen`, { method: "POST" }, owner);
    await expect(send(writeToken.klartext, "nach Widerruf")).rejects.toMatchObject({ responseCode: 535 });
  });
});
