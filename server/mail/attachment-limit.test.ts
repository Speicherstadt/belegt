import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { MAX_ATTACHMENTS } from "./attachment-limit.ts";
import { importMail, ingestMail, loadDocumentMail } from "./mail-import.ts";

/** Eine Mail mit vielen kleinen Dateien; die Bilder aus dem Text stehen vor den Dateien */
const mailWith = (files: string[], images: string[] = []) =>
  new TextEncoder().encode(
    [
      "From: kunde@example.org",
      "To: anna@example.org",
      `Subject: ${files.length} Dateien`,
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "Der Text der Mail",
      ...images.flatMap((x) => [
        "--b",
        "Content-Type: image/png",
        "Content-Disposition: inline",
        `Content-ID: <${x}>`,
        "",
        x,
      ]),
      ...files.flatMap((x) => ["--b", `Content-Disposition: attachment; filename="${x}.txt"`, "", x]),
      "--b--",
      "",
    ].join("\r\n"),
  );
const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}-${i}`);

describe.skipIf(!testDatenbankUrl)("Mail mit sehr vielen Anhängen", { timeout: 120_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(() => t?.aufraeumen());
  const original = async (id: string) => {
    const [d] = await t.sql`select sha256 from dokumente where id = ${id}`;
    return Buffer.from(await t.speicher.laden(d!.sha256));
  };

  it("macht bis zur Grenze jede Datei zum Dokument, ohne Hinweis", async () => {
    const { neu } = await importMail(t, mailWith(names("genau", MAX_ATTACHMENTS)), "test");
    const mail = (await loadDocumentMail(t.db, neu[0]!))!;
    expect(mail.anhaenge).toHaveLength(MAX_ATTACHMENTS);
    expect(mail.text.trim()).toBe("Der Text der Mail");
  });

  it("nennt darüber hinaus im Text, wie viele nur im Original stehen, und lässt das Original ganz", async () => {
    // Zwei der letzten liegen schon im Archiv; sie bleiben mit der Mail verknüpft
    const files = names("viele", MAX_ATTACHMENTS + 10);
    const known = files.slice(-2);
    await importMail(t, mailWith(known), "test");
    const raw = mailWith(files, names("bild", 5));
    const { id, created } = await ingestMail(t, raw, "mail", "test");
    expect(created).toBe(true);
    const mail = (await loadDocumentMail(t.db, id))!;
    const attached = mail.anhaenge.map((a) => a.dateiname);
    expect(attached).toHaveLength(MAX_ATTACHMENTS + 2);
    expect(attached).toEqual(expect.arrayContaining(known.map((n) => `${n}.txt`)));
    // 1.015 Anhänge, davon 1.002 Dokumente
    expect(mail.text).toMatch(/^\[Hinweis von Belegt: Diese Mail hat 1015 Anhänge\. 13 davon .* nur im Original/);
    expect(mail.text).toContain("Der Text der Mail");
    expect((await original(id)).equals(Buffer.from(raw))).toBe(true);
    // Dieselbe Datei hundertfach: Eine Verknüpfung genügt
    const same = await ingestMail(
      t,
      mailWith([...files, ...Array.from({ length: 500 }, () => known[0]!)]),
      "mail",
      "test",
    );
    expect((await loadDocumentMail(t.db, same.id))!.anhaenge).toHaveLength(MAX_ATTACHMENTS + 2);
    // Noch einmal: dieselbe Mail, nichts Neues
    expect(await ingestMail(t, raw, "mail", "test")).toMatchObject({ id, created: false });
  });
});
