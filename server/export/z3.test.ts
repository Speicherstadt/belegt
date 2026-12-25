import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailAufnehmen } from "../mail/import.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";
import { csv } from "./z3-csv.ts";
import { deliveryRows, mailRows } from "./z3-mails.ts";
import { fieldRows, tagRows } from "./z3-organization.ts";

// Ohne ignoreBOM würde der Decoder das BOM still entfernen, das die Tabellen tragen sollen
const strFromU8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

describe("csv", () => {
  it("setzt BOM, Semikolon, CRLF und Anführungszeichen nach RFC 4180", () => {
    expect(
      csv(
        ["a", "b"],
        [
          ["x;y", 'sagt "hallo"'],
          [1, null],
        ],
      ),
    ).toBe('﻿a;b\r\n"x;y";"sagt ""hallo"""\r\n1;\r\n');
  });
});

describe.skipIf(!testDatenbankUrl)("Z3-Export gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  let taxAdvisor: string;
  const asUser =
    (cookie: string) =>
    (path: string, init: RequestInit = {}) =>
      t.anfrage(path, init, cookie);
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const year = today.slice(0, 4);

  async function upload(content: string, name: string, classification?: object) {
    const form = new FormData();
    form.append("datei", new File([new TextEncoder().encode(content)], name));
    const d = await (await asUser(owner)("/api/dokumente", { method: "POST", body: form })).json();
    if (classification) await asUser(owner)(`/api/dokumente/${d.id}/einordnung`, json(classification));
    return d as { id: string; sha256: string };
  }

  async function downloadExport(cookie: string, from: string, to: string) {
    const res = await asUser(cookie)(`/api/export?von=${from}&bis=${to}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    return unzipSync(new Uint8Array(await res.arrayBuffer()));
  }

  let receipt: { id: string; sha256: string };
  let oldDocument: { id: string };
  let unclassified: { id: string };
  let deleted: { id: string };

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    const { pfad: invitationPath } = await (
      await asUser(owner)("/api/einladungen", json({ rolle: "steuerberatung" }))
    ).json();
    taxAdvisor = (
      await t.registrieren("kanzlei@example.org", "ein-langes-passwort", {
        "x-belegt-einladung": invitationPath.split("/").pop(),
      })
    ).cookie;
    receipt = await upload("%PDF-1.7\n% Rechnung 42\n", "../../Rechnung;42.pdf", {
      art: "beleg",
      entstanden: `${year}-03-01`,
      titel: 'Rechnung "Nr. 42"',
      korrespondent: "Muster GmbH",
    });
    const tag = async (name: string) => (await (await asUser(owner)("/api/tags", json({ name }))).json()).id;
    const documentType = (await (await asUser(owner)("/api/dokumenttypen", json({ name: "Eingangsrechnung" }))).json())
      .id;
    const amount = (await (await asUser(owner)("/api/felder", json({ name: "Summe", typ: "betrag" }))).json()).id;
    const dueDate = (await (await asUser(owner)("/api/felder", json({ name: "Fällig", typ: "datum" }))).json()).id;
    await asUser(owner)(
      `/api/dokumente/${receipt.id}/ordnung`,
      json({
        tagsHinzu: [await tag("Steuer; 2026"), await tag("Auto")],
        dokumenttyp: documentType,
        felder: [
          { feldId: amount, wert: "1.234,56" },
          { feldId: dueDate, wert: `${year}-04-01` },
        ],
      }),
    );
    oldDocument = await upload("%PDF-1.7\n% alter Beleg\n", "alt.pdf", { art: "beleg", entstanden: "2019-05-01" });
    unclassified = await upload("noch nicht eingeordnet", "eingang.txt");
    deleted = await upload("frei abgelegt", "frei.txt", { art: "frei", entstanden: `${year}-02-01` });
    expect((await asUser(owner)(`/api/dokumente/${deleted.id}/loeschung`, { method: "POST" })).status).toBe(201);
  });
  afterAll(() => t?.aufraeumen());

  // Postgres nimmt je Abfrage höchstens 65 535 Parameter
  it("exportiert auch Zeiträume mit mehr als 65 535 Dokumenten", async () => {
    const [row] = await t.sql<{ ids: string[] }[]>`
      select array_agg(gen_random_uuid()) || ${receipt.id}::uuid as ids from generate_series(1, 70000)`;
    const ids = row!.ids;
    expect(await mailRows(t.db, ids)).toEqual([]);
    expect(await deliveryRows(t.db, ids)).toEqual([]);
    expect((await tagRows(t.db, ids)).map((z) => [z[0], z[2]])).toEqual([
      [receipt.id, "Auto"],
      [receipt.id, "Steuer; 2026"],
    ]);
    expect((await fieldRows(t.db, ids)).map((z) => [z[0], z[2]])).toEqual([
      [receipt.id, "Fällig"],
      [receipt.id, "Summe"],
    ]);
  });

  it("liefert Originale, CSVs, index.xml, Prüfwert und Prüfsummen für den Zeitraum", async () => {
    const zip = await downloadExport(owner, `${year}-01-01`, `${year}-12-31`);
    const names = Object.keys(zip).sort();
    const receiptPath = `dokumente/${receipt.id}/__.._Rechnung;42.pdf`;
    expect(names).toEqual(
      [
        "dokumente.csv",
        "felder.csv",
        "index.xml",
        "mails.csv",
        "protokoll.csv",
        "tags.csv",
        "zustellungen.csv",
        "pruefsummen.sha256",
        "pruefwert.txt",
        "zeitstempel.csv",
        receiptPath,
        `dokumente/${unclassified.id}/eingang.txt`,
      ].sort(),
    );
    // Das Original kommt Byte für Byte, der Name führt aus seinem Ordner nicht heraus
    expect(strFromU8(zip[receiptPath]!)).toBe("%PDF-1.7\n% Rechnung 42\n");

    const documents = strFromU8(zip["dokumente.csv"]!);
    expect(documents.startsWith("﻿ID;Dateiname;Typ;Größe;SHA-256;")).toBe(true);
    const row = documents.split("\r\n").find((z) => z.startsWith(receipt.id))!;
    expect(row).toContain(`;beleg;${year}-03-01;${Number(year) + 8}-12-31;"Rechnung ""Nr. 42""";Muster GmbH;`);
    expect(row).toContain(`"${receiptPath}"`);
    // ASN, Dokumenttyp, Tags und der Korrespondent der Liste hinten angehängt; ein Tag mit Semikolon steht in
    // Anführungszeichen
    const [{ nummer: number }] =
      (await t.sql`select nummer from archivnummern where dokument_id = ${receipt.id}`) as unknown as [
        { nummer: string },
      ];
    expect(row.endsWith(`;${number};Eingangsrechnung;"Auto, Steuer; 2026";Muster GmbH`)).toBe(true);
    expect(documents.split("\r\n")[0]!.endsWith(";Pfad;ASN;Dokumenttyp;Tags;Korrespondent (Liste)")).toBe(true);

    const tags = strFromU8(zip["tags.csv"]!).split("\r\n");
    expect(tags[0]).toBe("\uFEFFDokument-ID;ASN;Tag");
    expect(tags).toContain(`${receipt.id};${number};Auto`);
    expect(tags).toContain(`${receipt.id};${number};"Steuer; 2026"`);
    const fields = strFromU8(zip["felder.csv"]!).split("\r\n");
    expect(fields[0]).toBe("\uFEFFDokument-ID;ASN;Feld;Feldtyp;Text;Zahl;Betrag EUR;Datum;Ja/Nein");
    expect(fields).toContain(`${receipt.id};${number};Summe;betrag;;;1234,56;;`);
    expect(fields).toContain(`${receipt.id};${number};Fällig;datum;;;;${year}-04-01;`);
    expect(documents).not.toContain(oldDocument.id);
    expect(documents).not.toContain(deleted.id);

    const index = strFromU8(zip["index.xml"]!);
    expect(index).toContain('<!DOCTYPE DataSet SYSTEM "gdpdu-01-03-2019.dtd">');
    for (const csvFile of ["dokumente.csv", "mails.csv", "zustellungen.csv", "tags.csv", "felder.csv", "protokoll.csv"])
      expect(index).toContain(`<URL>${csvFile}</URL>`);
    // Der Betrag ist eine Zahl mit zwei Nachkommastellen, das Datum ein Datum, die ASN ganzzahlig
    expect(index).toMatch(/<Name>Betrag EUR<\/Name>\s*<Numeric><Accuracy>2<\/Accuracy><\/Numeric>/);
    expect(index).toMatch(/<Name>Datum<\/Name>\s*<Date><Format>YYYY-MM-DD<\/Format><\/Date>/);
    expect(index).toMatch(/<Name>ASN<\/Name>\s*<Numeric><Accuracy>0<\/Accuracy><\/Numeric>/);
    // Jede Tabelle in der index.xml hat so viele Spalten wie ihre Kopfzeile
    for (const csvFile of ["dokumente.csv", "tags.csv", "felder.csv"]) {
      const table = index.split("<Table>").find((x) => x.includes(`<URL>${csvFile}</URL>`))!;
      const columns = (table.match(/<VariableColumn>/g) ?? []).length;
      expect(columns, csvFile).toBe(strFromU8(zip[csvFile]!).split("\r\n")[0]!.split(";").length);
    }
    // Zuordnungen stehen im Protokoll
    expect(strFromU8(zip["protokoll.csv"]!)).toContain(";dokument_tags;");

    // Jede Datei außer der Liste selbst steht mit ihrem SHA-256 in pruefsummen.sha256
    const checksums = strFromU8(zip["pruefsummen.sha256"]!).trim().split("\n");
    expect(checksums).toHaveLength(names.length - 1);
    for (const z of checksums) {
      const [hash, name] = z.split("  ");
      expect(createHash("sha256").update(zip[name!]!).digest("hex")).toBe(hash);
    }

    const [head] = await t.sql`select seq, encode(hash, 'hex') as hash from audit_chain`;
    expect(strFromU8(zip["pruefwert.txt"]!)).toContain(head!.hash);

    // Der Löschnachweis steht im Protokoll, auch wenn das Dokument fehlt
    const auditLog = strFromU8(zip["protokoll.csv"]!);
    expect(auditLog).toContain(";loeschungen;");
    expect(auditLog.split("\r\n")[0]).toBe("﻿Nr;Zeitpunkt;Akteur;Tabelle;Zeile;Aktion;Neuer Wert;Hash Vorgänger;Hash");
  });

  it("Korrespondent: der versiegelte Text der Einordnung und der heutige Name der Liste nebeneinander", async () => {
    const [k] = (await (await asUser(owner)("/api/korrespondenten")).json()) as { id: string; name: string }[];
    expect(k!.name).toBe("Muster GmbH");
    expect(
      (await asUser(owner)(`/api/korrespondenten/${k!.id}`, { ...json({ name: "Muster AG" }), method: "PATCH" }))
        .status,
    ).toBe(200);
    const zip = await downloadExport(owner, `${year}-01-01`, `${year}-12-31`);
    const row = strFromU8(zip["dokumente.csv"]!)
      .split("\r\n")
      .find((z) => z.startsWith(receipt.id))!;
    expect(row).toContain(`;"Rechnung ""Nr. 42""";Muster GmbH;`);
    expect(row.endsWith(";Muster AG")).toBe(true);
    const auditLog = strFromU8(zip["protokoll.csv"]!);
    expect(auditLog).toContain(";korrespondenten;");
    expect(auditLog).toContain(";dokument_korrespondenten;");
  });

  it("gibt dem Prüfer im Protokoll die Zuordnungen seiner Dokumente, nicht die Verwaltung der Tags", async () => {
    const { pfad: invitationPath } = await (
      await asUser(owner)(
        "/api/einladungen",
        json({ rolle: "pruefer", zeitraum: { von: `${year}-01-01`, bis: `${year}-12-31` } }),
      )
    ).json();
    const auditor = (
      await t.registrieren("pruefer@example.org", "ein-langes-passwort", {
        "x-belegt-einladung": invitationPath.split("/").pop(),
      })
    ).cookie;
    const zip = await downloadExport(auditor, `${year}-01-01`, `${year}-12-31`);
    const rows = strFromU8(zip["protokoll.csv"]!).split("\r\n");
    const tables = new Set(rows.slice(1).map((z) => z.split(";")[3]));
    expect(tables).toContain("dokument_tags");
    expect(tables).toContain("feldwerte");
    expect(tables).toContain("dokument_dokumenttypen");
    // Zuordnung und Umbenennung des Korrespondenten seiner Dokumente gehören zu deren Nachweis
    expect(tables).toContain("dokument_korrespondenten");
    expect(tables).toContain("korrespondenten");
    expect(tables).not.toContain("tags");
    expect(tables).not.toContain("felder");
    expect(strFromU8(zip["tags.csv"]!)).toContain("Auto");
    // Die Archivnummer gehört zum Dokument wie seine Einordnung: Eintrag und Siegel stehen im Protokoll
    const [asn] = await t.sql<{ id: string }[]>`select id::text from archivnummern where dokument_id = ${receipt.id}`;
    const rowsForAsn = rows.filter((z) => z.includes(asn!.id));
    expect(rowsForAsn.map((z) => z.split(";")[3]).sort()).toEqual(["archivnummern", "seals"]);
  });

  it("nimmt Mails mit ihrem Kopf auf", async () => {
    const eml = [
      "From: Lieferant <rechnung@example.org>",
      "To: anna@example.org",
      "Subject: Rechnung Juni",
      "Message-ID: <juni@example.org>",
      `Date: Mon, 1 Jun ${year} 10:00:00 +0200`,
      "",
      "Anbei die Rechnung.",
      "",
    ].join("\r\n");
    const form = new FormData();
    form.append("datei", new File([eml], "juni.eml"));
    const { neu: createdIds } = await (await asUser(owner)("/api/mails", { method: "POST", body: form })).json();
    const zip = await downloadExport(owner, today, today);
    const mails = strFromU8(zip["mails.csv"]!);
    expect(mails).toContain(
      `${createdIds[0]};<juni@example.org>;;rechnung@example.org;anna@example.org;Rechnung Juni;`,
    );
  });

  it("nennt Cc und je Zustellung die Empfänger des Umschlags, auch dem Prüfer, mit Eintrag und Siegel im Protokoll", async () => {
    const eml = (subject: string, ...headers: string[]) =>
      new TextEncoder().encode(
        ["From: anna@example.org", "To: b@example.org", ...headers, `Subject: ${subject}`, "", "Text", ""].join("\r\n"),
      );
    const envelope = { sender: "anna@example.org", recipients: ["b@example.org", "bcc@example.net"] };
    const withCc = await mailAufnehmen(t, eml("Mit Cc", "Cc: c@example.org, d@example.org"), "mail", "test", {
      envelope,
    });
    const bounce = { sender: "", recipients: ["b@example.org"] };
    const without = await mailAufnehmen(t, eml("Ohne Cc"), "mail", "test", { envelope: bounce });
    // Eine Mail von vor der Spalte: Cc ist unbekannt, nicht leer
    const old = await mailAufnehmen(t, eml("Bestand"), "mail", "test");
    await t.sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update mails set kopie = null where dokument_id = ${old.id}`;
    });
    const auditor = await zugangAnlegen(t, owner, "auditor@example.org", {
      rolle: "pruefer",
      zeitraum: { von: today, bis: today },
    });

    for (const cookie of [owner, taxAdvisor, auditor]) {
      const zip = await downloadExport(cookie, today, today);
      const mails = strFromU8(zip["mails.csv"]!).split("\r\n");
      expect(mails[0]).toMatch(/;Gesendet;Cc$/);
      const cc = (id: string) =>
        mails
          .find((z) => z.startsWith(id))!
          .split(";")
          .at(-1);
      expect([withCc.id, without.id, old.id].map(cc)).toEqual(["c@example.org, d@example.org", "", "unbekannt"]);

      const [header, ...rows] = strFromU8(zip["zustellungen.csv"]!).trim().split("\r\n");
      expect(header).toBe("Zustellung-ID;Dokument-ID;Zeitpunkt;Umschlagabsender;Umschlagempfänger;Herkunft");
      const recipients = rows.map((z) => z.split(";")).map(([, id, , from, to, origin]) => [id, from, to, origin]);
      expect(recipients).toEqual([
        [withCc.id, "anna@example.org", "b@example.org", "umschlag"],
        [withCc.id, "anna@example.org", "bcc@example.net", "umschlag"],
        [without.id, "<>", "b@example.org", "umschlag"],
      ]);
      const deliveryId = rows[0]!.split(";")[0]!;
      const log = strFromU8(zip["protokoll.csv"]!).split("\r\n");
      const tables = log.filter((z) => z.includes(deliveryId)).map((z) => z.split(";")[3]);
      expect(tables).toEqual(["mail_zustellungen", "seals"]);
      expect(strFromU8(zip["index.xml"]!)).toContain("<URL>zustellungen.csv</URL>");
    }
  });

  it("lässt auch die Steuerberatung exportieren und lehnt einen ungültigen Zeitraum ab", async () => {
    const zip = await downloadExport(taxAdvisor, "2019-01-01", "2019-12-31");
    expect(Object.keys(zip)).toContain(`dokumente/${oldDocument.id}/alt.pdf`);
    expect((await asUser(taxAdvisor)("/api/export?von=2026-02-30&bis=2026-12-31")).status).toBe(400);
    expect((await asUser(taxAdvisor)("/api/export?von=2026-12-31&bis=2026-01-01")).status).toBe(400);
    expect((await asUser(taxAdvisor)("/api/export")).status).toBe(400);
  });

  it("bricht ab, statt ein verändertes Original auszuliefern", async () => {
    const [row] = await t.sql`select sha256 from dokumente where id = ${oldDocument.id}`;
    await writeFile(t.speicher.pfad(row!.sha256), "verändert");
    const res = await asUser(owner)("/api/export?von=2019-01-01&bis=2019-12-31");
    await expect(res.arrayBuffer()).rejects.toThrow();
  });
});
