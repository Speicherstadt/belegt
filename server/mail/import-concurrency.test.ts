import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestDocumentOnce } from "../documents/duplicates.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { ingestMail } from "./mail-import.ts";

/*
 * Eine Mail mit Anhang kommt an, während derselbe Anhang auf anderem Weg aufgenommen wird: als eigene Mail oder als
 * Upload. Die Mail braucht die Sperren aller Hashes, bevor ihre erste Zeile die Hash-Kette sperrt; sonst warten beide
 * Transaktionen aufeinander.
 */
describe.skipIf(!testDatenbankUrl)("Mail und gleichzeitig ihr Anhang", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  const envelope = { sender: "a@example.org", recipients: ["c@example.org"] };
  const bytes = (...lines: string[]) => new TextEncoder().encode(lines.join("\r\n"));
  const mailWith = (subject: string, type: string, ...attachments: Uint8Array[]) =>
    bytes(
      "From: b@example.org",
      "To: c@example.org",
      `Subject: ${subject}`,
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain",
      "",
      "siehe Anhang",
      ...attachments.flatMap((a, i) => [
        "--g",
        `Content-Type: ${type}`,
        `Content-Disposition: attachment; filename=anhang-${i}`,
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(a).toString("base64"),
      ]),
      "--g--",
      "",
    );
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  /** Startet das zweite, während die langsame Mail läuft; gibt die Fehler beider zurück */
  async function overlapping(first: Promise<unknown>, second: () => Promise<unknown>) {
    const settled = Promise.allSettled([first, wait(200).then(second)]);
    return (await settled).flatMap((r) =>
      r.status === "rejected" ? [r.reason.cause?.message ?? r.reason.message] : [],
    );
  }

  beforeAll(async () => {
    t = await testApp();
    // Hält eine Mail „WG …“ nach ihrer Zeile in mails kurz an, damit die Reihenfolge feststeht
    await t.sql.unsafe(`create function test_langsam() returns trigger language plpgsql as
      'begin if new.betreff like ''WG%'' then perform pg_sleep(0.6); end if; return null; end'`);
    await t.sql`create trigger test_langsam after insert on mails for each row execute function test_langsam()`;
  });
  afterAll(async () => {
    await t?.aufraeumen();
  });

  it("nimmt eine Mail und eine zweite, die sie als .eml anhängt, ohne Deadlock auf", async () => {
    const inner = bytes("From: a@example.org", "To: b@example.org", "Subject: Innen", "", "Text", "");
    const outer = mailWith("WG Mail", "message/rfc822", inner);
    const errors = await overlapping(ingestMail(t, outer, "mail", "test", { envelope }), () =>
      ingestMail(t, inner, "mail", "test", { envelope }),
    );
    expect(errors).toEqual([]);
  });

  it("nimmt eine Mail und den Upload ihres Anhangs ohne Deadlock auf, der Anhang bleibt ein Dokument", async () => {
    const file = bytes("%PDF-1.7", "% Rechnung", "");
    const outer = mailWith("WG Rechnung", "application/pdf", file, file);
    const upload = () => ingestDocumentOnce(t, { bytes: file, fileName: "r.pdf", source: "upload", actor: "test" });
    expect(await overlapping(ingestMail(t, outer, "mail", "test", { envelope }), upload)).toEqual([]);
    const { existing: vorhanden } = await upload();
    expect(vorhanden).toBeDefined();
    const [n] = await t.sql`select count(*)::int as n from dokumente
      where sha256 = (select sha256 from dokumente where id = ${vorhanden!.id})`;
    expect(n!.n).toBe(1);
  });
});
