import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { recordTimestamp } from "./timestamps.ts";
import { hasOpenSsl, testTsa } from "./tsa-test.ts";

describe.skipIf(!testDatenbankUrl || !hasOpenSsl)("Zeitstempel über die Kette gegen Postgres", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let tsa: Awaited<ReturnType<typeof testTsa>>;
  let cookie: string;
  const upload = async (content: string) => {
    const form = new FormData();
    form.append("datei", new File([content], `${content}.txt`));
    await t.anfrage("/api/dokumente", { method: "POST", body: form }, cookie);
  };

  beforeAll(async () => {
    tsa = await testTsa();
    t = await testApp();
    cookie = (await t.registrieren("anna@example.org")).cookie;
    await upload("erstes");
  });
  afterAll(async () => {
    await t?.aufraeumen();
    await tsa?.close();
  });

  it("stempelt den Kopf der Kette, prüfbar mit openssl, und nur wenn etwas dazukam", async () => {
    const [head] = await t.sql`select seq::int, encode(hash, 'hex') as hash from audit_chain`;
    const z = await recordTimestamp(t.db, tsa.url);
    expect(z?.seq).toBe(head!.seq);
    const [row] = await t.sql`select hash, token from zeitstempel`;
    expect(row!.hash).toBe(head!.hash);
    expect(tsa.verify(row!.token, head!.hash)).toBe(true);

    // Der Eintrag des Zeitstempels selbst ist nichts Neues
    expect(await recordTimestamp(t.db, tsa.url)).toBeNull();
    await upload("zweites");
    expect(await recordTimestamp(t.db, tsa.url, { intervalHours: 24 })).toBeNull();
    expect(await recordTimestamp(t.db, tsa.url)).not.toBeNull();
    expect(tsa.state.requests).toBe(2);
  });

  it("ist versiegelt: weder ändern noch löschen", async () => {
    await expect(t.sql`update zeitstempel set dienst = 'anders'`).rejects.toThrow();
    await expect(t.sql`delete from zeitstempel`).rejects.toThrow();
  });

  it("nennt Zeitstempel in Liste, Prüfbericht und Z3-Export, mit dem Token zum Herunterladen", async () => {
    const list = await (await t.anfrage("/api/zeitstempel", {}, cookie)).json();
    expect(list).toHaveLength(2);
    const token = await t.anfrage(`/api/zeitstempel/${list[0].id}/token`, {}, cookie);
    expect(token.headers.get("content-disposition")).toBe(`attachment; filename="zeitstempel-${list[0].seq}.tst"`);
    const bytes = new Uint8Array(await token.arrayBuffer());
    expect(tsa.verify(bytes, list[0].hash)).toBe(true);

    const { bericht: report } = await (await t.anfrage("/api/pruefung", {}, cookie)).json();
    expect(report.zeitstempel).toMatchObject({ seq: list[0].seq, dienst: tsa.url });
    const procedureDocumentation = JSON.stringify(await (await t.anfrage("/api/verfahrensdoku", {}, cookie)).json());
    expect(procedureDocumentation).toContain(`Zeitstempeldienst nach RFC 3161 bestätigen (${tsa.url})`);

    const today = new Date().toISOString().slice(0, 10);
    const zip = unzipSync(
      new Uint8Array(await (await t.anfrage(`/api/export?von=${today}&bis=${today}`, {}, cookie)).arrayBuffer()),
    );
    expect(new TextDecoder().decode(zip["zeitstempel.csv"]!)).toContain(list[0].hash);
    const exportedToken = zip[`zeitstempel/${list[0].seq}.tst`]!;
    expect(createHash("sha256").update(exportedToken).digest("hex")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });
});
