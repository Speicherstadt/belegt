import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAIL_ARCHIVE_UPLOAD, PST_MIME_TYPE } from "../documents/mail-archive.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

/* Ganze Mailarchive sehen nur Zugänge ohne Einschränkung (docs/zugaenge.md#mailarchive) */
describe.skipIf(!testDatenbankUrl)("Ganze Mailarchive", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let ids: Record<
    "byContent" | "ost" | "mbox" | "mailWithArchive" | "attached" | "noExtension" | "mail" | "text",
    string
  >;
  const restricted: Record<string, string> = {};
  const unrestricted: Record<string, string> = {};

  const pst = (text: string) => new TextEncoder().encode(`!BDN\u0000\u0001${text}`);
  const uploadAs = (cookie: string, bytes: Uint8Array | string, name: string, path = "/api/dokumente") => {
    const form = new FormData();
    form.append("datei", new File([bytes as BlobPart], name));
    return t.anfrage(path, { method: "POST", body: form }, cookie);
  };
  const upload = async (bytes: Uint8Array | string, name: string) =>
    (await (await uploadAs(owner, bytes, name)).json()).id as string;
  const importMail = async (raw: string) =>
    (await (await uploadAs(owner, raw, "mail.eml", "/api/mails")).json()).neu[0] as string;
  const get = (cookie: string, path: string) => t.anfrage(path, {}, cookie);
  const unzip = async (res: Response) => unzipSync(new Uint8Array(await res.arrayBuffer()));
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const mailWithArchive = await importMail(
      [
        "From: mia@example.org",
        "To: anna@example.org",
        "Subject: Postfach",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "",
        "Text",
        "--b",
        "Content-Type: application/octet-stream",
        'Content-Disposition: attachment; filename="angehängt.pst"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(pst("angehängt")).toString("base64"),
        "--b--",
        "",
      ].join("\r\n"),
    );
    const view = await (await get(owner, `/api/dokumente/${mailWithArchive}/mail`)).json();
    ids = {
      byContent: await upload(pst("eins"), "Postfach ohne Endung"),
      // Der Inhalt sagt nichts: So liegen auch Outlook-Dateien von früher im Archiv
      ost: await upload(new Uint8Array([0, 1, 2, 3]), "Postfach.OST"),
      mbox: await upload("From a@example.org Mon Jan  1 00:00:00 2024\nSubject: x\n\ny\n", "alle.mbox"),
      noExtension: await upload("From - Mon Jan  1 00:00:00 2024\nSubject: x\n\nz\n", "Export"),
      mailWithArchive,
      attached: view.anhaenge[0].dokumentId,
      mail: await importMail("From: mia@example.org\r\nTo: anna@example.org\r\nSubject: Einzeln\r\n\r\nPostfach"),
      text: await upload("Postfach", "Notiz.txt"),
    };
    const tag = await t.anfrage(
      "/api/tags",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Personal" }) },
      owner,
    );
    const ohneTags = [(await tag.json()).id as string];
    const employee = (name: string, sichtbereich: object) =>
      zugangAnlegen(t, owner, `${name}@example.org`, { rolle: "mitarbeiter", recht: "bearbeiten", sichtbereich });
    restricted.Mitarbeiter = await employee("mia", { ohneTags });
    restricted["Mitarbeiter mit eigenen Mails"] = await employee("max", {
      ohneTags,
      mailadressen: ["mia@example.org"],
    });
    restricted.Prüfer = await zugangAnlegen(t, owner, "pruefer@example.org", {
      rolle: "pruefer",
      zeitraum: { von: "2020-01-01", bis: today },
    });
    unrestricted.Inhaber = owner;
    unrestricted.Steuerberatung = await zugangAnlegen(t, owner, "kanzlei@example.org", { rolle: "steuerberatung" });
    unrestricted["Mitarbeiter mit leerem Sichtbereich"] = await employee("lea", {});
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  const archives = () => [ids.byContent, ids.ost, ids.mbox, ids.noExtension, ids.mailWithArchive, ids.attached];
  const listed = async (cookie: string, query = "") =>
    ((await (await get(cookie, `/api/dokumente${query}`)).json()) as { id: string }[]).map((d) => d.id).sort();

  it("erkennt eine Outlook-Datei am Inhalt", async () => {
    const document = await (await get(owner, `/api/dokumente/${ids.byContent}`)).json();
    expect(document.mimeType).toBe(PST_MIME_TYPE);
  });

  it.each(["Mitarbeiter", "Mitarbeiter mit eigenen Mails", "Prüfer"])(
    "%s sieht die einzelnen Mails, nicht das Archiv, in Liste, Zahl, Suche, ZIP und einzeln",
    async (role) => {
      const cookie = restricted[role]!;
      const visible = [ids.mail, ids.text].sort();
      expect(await listed(cookie)).toEqual(visible);
      expect((await get(cookie, "/api/dokumente")).headers.get("x-gesamt")).toBe("2");
      expect(await listed(cookie, "?q=Postfach")).toEqual(visible);
      for (const id of archives())
        for (const path of ["", "/datei", "/mail"])
          expect((await get(cookie, `/api/dokumente/${id}${path}`)).status, path).toBe(404);
      const zip = await unzip(await get(cookie, `/api/dokumente/zip?ids=${Object.values(ids).join(",")}`));
      expect(Object.keys(zip)).toHaveLength(2);
    },
  );

  it.each(["Inhaber", "Steuerberatung", "Mitarbeiter mit leerem Sichtbereich"])("%s sieht alles", async (role) => {
    expect(await listed(unrestricted[role]!)).toEqual(Object.values(ids).sort());
  });

  it("sagt dem Mitarbeiter beim Hochladen, dass der Inhaber die Datei aufnimmt", async () => {
    for (const [bytes, name] of [
      [pst("neu"), "neu.bin"],
      ["From x\n", "neu.mbox"],
      ["From mia@example.org Tue Jan  2 10:00:00 2024\nSubject: x\n\ny\n", "neu"],
    ] as const) {
      const res = await uploadAs(restricted.Mitarbeiter!, bytes, name);
      expect(res.status).toBe(403);
      expect((await res.json()).fehler).toBe(MAIL_ARCHIVE_UPLOAD);
    }
    expect(await listed(owner)).toEqual(Object.values(ids).sort());
  });

  it("nennt im Z3-Export des Prüfers, welche Dateien fehlen und warum; beim Inhaber fehlt keine", async () => {
    const path = `/api/export?von=2020-01-01&bis=${today}`;
    const files = (zip: Record<string, Uint8Array>) => Object.keys(zip).filter((name) => name.startsWith("dokumente/"));
    const zip = await unzip(await get(restricted.Prüfer!, path));
    expect(
      files(zip)
        .map((name) => name.split("/")[1])
        .sort(),
    ).toEqual([ids.mail, ids.text].sort());
    const missing = strFromU8(zip["nicht-enthalten.txt"]!).trim().split("\n");
    expect(missing).toHaveLength(archives().length);
    expect(missing.every((line) => /^ASN \d+, .+: ganzes Mailarchiv/.test(line))).toBe(true);
    for (const id of archives()) expect(strFromU8(zip["dokumente.csv"]!)).toContain(id);
    expect(strFromU8(zip["dokumente.csv"]!)).not.toContain(`dokumente/${ids.byContent}`);
    expect(strFromU8(zip["pruefsummen.sha256"]!)).toContain("nicht-enthalten.txt");

    const complete = await unzip(await get(owner, path));
    expect(files(complete)).toHaveLength(Object.keys(ids).length);
    expect(complete["nicht-enthalten.txt"]).toBeUndefined();
  });

  it("verbirgt eine Mail, die ein Archiv unter seinem Namen anhängt, auch wenn dieselbe Datei schon anders hieß", async () => {
    const content = "From x\n\ny\n";
    const existing = await upload(content, "Notiz zwei.txt");
    const mail = await importMail(
      [
        "From: mia@example.org",
        "Subject: Namen",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "",
        "Text",
        "--b",
        "Content-Type: application/mbox",
        'Content-Disposition: attachment; filename="alle.mbox"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(content).toString("base64"),
        "--b--",
        "",
      ].join("\r\n"),
    );
    for (const cookie of Object.values(restricted)) {
      expect(await listed(cookie)).not.toContain(mail);
      expect((await get(cookie, `/api/dokumente/${mail}`)).status).toBe(404);
      expect((await get(cookie, `/api/dokumente/${existing}`)).status).toBe(200);
    }
    expect((await get(owner, `/api/dokumente/${mail}`)).status).toBe(200);
  });

  it("schreibt je fehlender Datei genau eine Zeile, auch bei Steuerzeichen im Namen", async () => {
    await upload(pst("Zeilen"), "a\nASN 999, b\u202e.pst");
    const zip = await unzip(await get(restricted.Prüfer!, `/api/export?von=2020-01-01&bis=${today}`));
    const lines = strFromU8(zip["nicht-enthalten.txt"]!).trimEnd().split("\n");
    expect(lines.filter((line) => line.includes("ASN 999"))).toEqual([
      expect.stringMatching(/^ASN \d+, a_ASN 999, b_\.pst: ganzes Mailarchiv/),
    ]);
  });
});
