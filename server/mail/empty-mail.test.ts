import type { AddressInfo } from "node:net";
import nodemailer, { type Transporter } from "nodemailer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { tokenAnlegen } from "../test-zugaenge.ts";
import { EmptyMailError, isEmptyMail } from "./empty-mail.ts";
import { importieren, mailAufnehmen } from "./import.ts";
import { smtpServer } from "./smtp.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const EMPTY = ["", "\r\n", " \t\r\n\r\n"];

it("hält nur für leer, was ausschließlich aus Leerraum besteht", () => {
  for (const text of EMPTY) expect(isEmptyMail(bytes(text)), JSON.stringify(text)).toBe(true);
  for (const text of ["x", "\r\n\r\nText", "Subject:\r\n", "\u0000"])
    expect(isEmptyMail(bytes(text)), JSON.stringify(text)).toBe(false);
});

/* Eine leere Mail ist nie ein Original: Kein Weg legt dafür ein Dokument an */
describe.skipIf(!testDatenbankUrl)("Leere Mails gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let journal: ReturnType<typeof smtpServer>;
  let transport: Transporter;
  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const pass = await tokenAnlegen(t, owner, "schreiben");
    journal = smtpServer(t);
    await new Promise<void>((ok) => journal.listen(0, "127.0.0.1", ok));
    const { port } = journal.server.address() as AddressInfo;
    transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port,
      ignoreTLS: true,
      auth: { user: "journal", pass },
    });
  });
  afterAll(async () => {
    if (journal) await new Promise<void>((ok) => journal.close(ok));
    await t?.aufraeumen();
  });
  const count = async () => (await t.sql`select count(*)::int as n from dokumente`)[0]!.n as number;
  const upload = (text: string, name: string) => {
    const form = new FormData();
    form.append("datei", new File([text], name));
    return t.anfrage("/api/mails", { method: "POST", body: form }, owner);
  };

  it.each(EMPTY)("lehnt %j beim Aufnehmen, beim Hochladen und im SMTP-Journal ab", async (text) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await count();
    await expect(mailAufnehmen(t, bytes(text), "mail", "test")).rejects.toThrow(EmptyMailError);
    const res = await upload(text, "leer.eml");
    expect([res.status, (await res.json()).fehler]).toEqual([400, expect.stringMatching(/leer/)]);
    // Endgültig: Der Absender bekommt sie zurück, statt dass sie nach einer Quittung fehlt
    const envelope = { from: "a@example.org", to: ["b@example.org"] };
    await expect(transport.sendMail({ envelope, raw: Buffer.from(text) })).rejects.toMatchObject({ responseCode: 554 });
    expect(await count()).toBe(before);
    vi.restoreAllMocks();
  });

  it("überspringt sie in einem Archiv und nennt die Zahl", async () => {
    const mbox = ["", "Subject: Eins\r\n\r\nText\r\n\r\n", "\r\n", "Subject: Zwei\r\n\r\nText\r\n\r\n"]
      .map((mail) => `From a@example.org Tue Nov  3 08:12:04 2026\r\n${mail}`)
      .join("");
    const res = await upload(mbox, "archiv.mbox");
    expect(res.status).toBe(201);
    const body = await res.json();
    expect([body.neu.length, body.leer]).toEqual([2, 2]);
  });

  it("überspringt sie auch in einer Outlook-Datei", async () => {
    const readPst = async function* () {
      yield bytes("\r\n");
      yield bytes("Subject: Drei\r\n\r\nText");
    };
    const pst = new Uint8Array([...bytes("!BDN"), ...new Uint8Array(600)]);
    expect(await importieren(t, pst, "test", "a.pst", readPst as never)).toMatchObject({
      neu: [expect.any(String)],
      leer: 1,
    });
  });
});
