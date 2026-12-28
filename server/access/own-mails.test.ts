import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Scope, scopeAddress } from "../../shared/roles.ts";
import { testApp } from "../test-app.ts";
import { testDatenbankUrl } from "../test-db.ts";
import { zugangAnlegen } from "../test-zugaenge.ts";

/* Mitarbeiter sehen Mails über ihre Mailadresse (server/access/document-visibility.ts, docs/mitarbeiter-mails.md#eigene-mails) */

describe("Mailadresse im Sichtbereich", () => {
  it("nimmt eine ganze Adresse, klein geschrieben, und sonst nichts", () => {
    expect(scopeAddress(" Mia@Example.ORG ")).toBe("mia@example.org");
    for (const no of ["", "mia", "@example.org", "mia@", "a@b.de, c@d.de", "Mia <mia@example.org>", "*@example.org x"])
      expect(scopeAddress(no), no).toBeNull();
  });
});

describe.skipIf(!testDatenbankUrl)("Eigene Mails gegen Postgres", { timeout: 60_000 }, () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let owner: string;
  const as = (cookie: string) => (path: string, init?: RequestInit) => t.anfrage(path, init, cookie);
  const json = (body: unknown, method = "POST"): RequestInit => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const get = async (cookie: string, path: string) => (await as(cookie)(path)).json();
  const ids = async (cookie: string, query = "") =>
    ((await get(cookie, `/api/dokumente?proSeite=100${query}`)) as { id: string }[]).map((d) => d.id).sort();
  const status = async (cookie: string, path: string) => (await as(cookie)(path)).status;

  const eml = (head: Record<string, string>, text: string, files: Record<string, string> = {}) =>
    [
      ...Object.entries(head).map(([k, v]) => `${k}: ${v}`),
      'Content-Type: multipart/mixed; boundary="g"',
      "",
      "--g",
      "Content-Type: text/plain; charset=utf-8",
      "",
      text,
      ...Object.entries(files).flatMap(([name, content]) => [
        "--g",
        `Content-Type: application/pdf; name="${name}.pdf"`,
        `Content-Disposition: attachment; filename="${name}.pdf"`,
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(`%PDF-1.7\n% ${content}\n`).toString("base64"),
      ]),
      "--g--",
      "",
    ].join("\r\n");
  async function mail(head: Record<string, string>, text: string, files: Record<string, string> = {}) {
    const form = new FormData();
    form.append("datei", new File([eml(head, text, files)], "mail.eml"));
    const { neu } = await (await as(owner)("/api/mails", { method: "POST", body: form })).json();
    const view = await get(owner, `/api/dokumente/${neu[0]}/mail`);
    return { id: neu[0] as string, files: view.anhaenge.map((a: { dokumentId: string }) => a.dokumentId) as string[] };
  }
  const employee = (email: string, scope: Partial<Scope>, recht: "lesen" | "bearbeiten" = "lesen") =>
    zugangAnlegen(t, owner, email, { rolle: "mitarbeiter", recht, sichtbereich: scope });
  const create = async (path: string, name: string) =>
    ((await (await as(owner)(path, json({ name }))).json()) as { id: string }).id;
  const organize = (id: string, change: unknown, cookie = owner) =>
    as(cookie)(`/api/dokumente/${id}/ordnung`, json(change));

  let from: Awaited<ReturnType<typeof mail>>;
  let to: typeof from;
  let cc: typeof from;
  /** Mail zwischen anderen, in derselben Unterhaltung und mit demselben Anhang wie „An“ */
  let foreign: typeof from;
  let similarAddress: typeof from;
  let letter: string;
  let secret: string;
  let project: string;
  let foreignTag: string;
  let mia: string;
  const only = (address: string, extra: Partial<Scope> = {}): Partial<Scope> => ({
    mailadressen: [address],
    nurEigeneMails: true,
    ...extra,
  });

  beforeAll(async () => {
    t = await testApp();
    owner = (await t.registrieren("anna@example.org")).cookie;
    secret = await create("/api/tags", "Personal");
    project = await create("/api/tags", "Projekt");
    foreignTag = await create("/api/tags", "Fusion");
    // Zuerst die fremde: Der gemeinsame Anhang gehört ihr, die eigene Mail verweist nur darauf
    foreign = await mail(
      { From: "chef@example.org", To: "tom@example.org", Subject: "Geheimplan", "Message-ID": "<fremd@example.org>" },
      "Nur zwischen uns.",
      { Vertrag: "gemeinsam", Nebenabrede: "nur-fremd" },
    );
    to = await mail(
      {
        From: "chef@example.org",
        To: "Mia <MIA@Example.org>, tom@example.org",
        Subject: "Vertragsentwurf",
        "Message-ID": "<an@example.org>",
        "In-Reply-To": "<fremd@example.org>",
      },
      "Zur Durchsicht.",
      { Vertrag: "gemeinsam", Anlage: "nur-eigene" },
    );
    from = await mail({ From: "mia@example.org", To: "kunde@example.net", Subject: "Angebot" }, "Anbei.");
    cc = await mail(
      { From: "chef@example.org", To: "tom@example.org", Cc: "mia@example.org", Subject: "Kopie" },
      "Zur Info.",
    );
    similarAddress = await mail(
      { From: "anna-mia@example.org", To: "mia@example.org.invalid", Subject: "Fast gleich" },
      "Andere Person.",
    );
    const form = new FormData();
    form.append("datei", new File(["%PDF-1.7\n% Brief\n"], "brief.pdf"));
    letter = (await (await as(owner)("/api/dokumente", { method: "POST", body: form })).json()).id;
    await organize(foreign.id, { tagsHinzu: [foreignTag] });
    mia = await employee("mia@example.org", only("Mia@Example.org"));
  }, 120_000);
  afterAll(() => t?.aufraeumen());

  const own = () => [from.id, to.id, ...to.files, cc.id].sort();

  it("zeigt genau die Mails mit der Adresse als Absender, An oder Cc und deren Anhänge", async () => {
    expect(await ids(mia)).toEqual(own());
    for (const id of own())
      for (const path of ["", "/datei", "/verlauf", "/inhalt", "/nachweis"])
        expect(await status(mia, `/api/dokumente/${id}${path}`), path).not.toBe(404);
    const hidden = [foreign.id, foreign.files.find((f) => !to.files.includes(f))!, similarAddress.id, letter];
    for (const id of hidden)
      for (const path of ["", "/datei", "/mail", "/verlauf", "/inhalt", "/nachweis", "/notizen", "/aehnliche"])
        expect(await status(mia, `/api/dokumente/${id}${path}`), path).toBe(404);
  });

  it("macht eine fremde Mail über den gemeinsamen Anhang nicht sichtbar", async () => {
    const shared = to.files.find((f) => foreign.files.includes(f))!;
    expect(shared).toBeTruthy();
    expect(await status(mia, `/api/dokumente/${shared}`)).toBe(200);
    // Der Anhang gehört der fremden Mail: weder ihr Kopf noch ihr Betreff in der Suche
    expect(await status(mia, `/api/dokumente/${shared}/mail`)).toBe(404);
    expect(await ids(mia, "&suche=Geheimplan")).toEqual([]);
    expect(await ids(mia, "&suche=Vertrag.pdf")).toContain(shared);
    // Auch dann nicht, wenn die fremde Mail sonst passte und bisher nur an ihren Anhängen scheiterte
    const both = await employee("mia-fusion@example.org", { tags: [foreignTag], mailadressen: ["mia@example.org"] });
    const nebenabrede = foreign.files.find((f) => f !== shared)!;
    await organize(nebenabrede, { tagsHinzu: [foreignTag] });
    try {
      expect(await ids(both)).toEqual([...own(), nebenabrede].sort());
      expect(await status(both, `/api/dokumente/${foreign.id}/datei`)).toBe(404);
    } finally {
      await organize(nebenabrede, { tagsWeg: [foreignTag] });
    }
  });

  it("verrät in Suche, Mailfilter, Zahlen, Unterhaltung, Listen und ZIP nichts von fremden Mails", async () => {
    const chef = await as(mia)("/api/dokumente?suche=von:chef");
    expect(((await chef.json()) as { id: string }[]).map((d) => d.id).sort()).toEqual([to.id, cc.id].sort());
    expect(chef.headers.get("x-gesamt")).toBe("2");
    expect(await ids(mia, "&suche=an:tom")).toEqual([to.id, cc.id].sort());
    expect(await ids(mia, "&suche=betreff:Geheimplan")).toEqual([]);
    expect((await get(mia, "/api/start")).gesamt).toBe(own().length);
    const view = await get(mia, `/api/dokumente/${to.id}/mail`);
    expect(view.unterhaltung.map((u: { dokumentId: string }) => u.dokumentId)).toEqual([to.id]);
    expect(JSON.stringify(view)).not.toContain("Geheimplan");
    expect(view.anhaenge).toHaveLength(2);
    // Namen von Tags, die nur an fremden Dokumenten hängen, sieht er nicht
    expect(await get(mia, "/api/tags")).toEqual([]);
    const zip = await as(mia)(`/api/dokumente/zip?ids=${to.id},${foreign.id}`);
    expect(zip.status).toBe(200);
    const content = Buffer.from(await zip.arrayBuffer()).toString("latin1");
    expect(content).toContain("Vertragsentwurf");
    expect(content).not.toContain("Geheimplan");
  });

  it("zeigt eine fremde Mail, die selbst an einer eigenen hängt, als Anhang, aber nicht ihre Anhänge", async () => {
    const forwarded = await mail(
      { From: "chef@example.org", To: "lea@example.org", Subject: "Intern", "Message-ID": "<intern@example.org>" },
      "Zur Weitergabe.",
      { Skizze: "skizze" },
    );
    const raw = Buffer.from(await (await as(owner)(`/api/dokumente/${forwarded.id}/datei`)).arrayBuffer());
    const envelope = eml({ From: "tom@example.org", To: "ben@example.org", Subject: "WG" }, "Siehe Anhang.").replace(
      "--g--",
      `--g\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment; filename="intern.eml"\r\nContent-Transfer-Encoding: base64\r\n\r\n${raw.toString("base64")}\r\n--g--`,
    );
    const form = new FormData();
    form.append("datei", new File([envelope], "wg.eml"));
    const { neu } = await (await as(owner)("/api/mails", { method: "POST", body: form })).json();
    const files = (await get(owner, `/api/dokumente/${neu[0]}/mail`)).anhaenge.map(
      (a: { dokumentId: string }) => a.dokumentId,
    );
    const ben = await employee("ben@example.org", only("ben@example.org"));
    expect(await ids(ben)).toEqual([neu[0], ...files].sort());
    expect(files).toContain(forwarded.id);
    expect(await status(ben, `/api/dokumente/${forwarded.files[0]}`)).toBe(404);
  });

  it("verbirgt eigene Mails mit einem ausgeschlossenen Tag, an der Mail oder an einem Anhang", async () => {
    const m = await employee("mia-ohne@example.org", only("mia@example.org", { ohneTags: [secret] }));
    expect(await ids(m)).toEqual(own());
    const attachment = to.files.find((f) => !foreign.files.includes(f))!;
    for (const tagged of [to.id, attachment]) {
      await organize(tagged, { tagsHinzu: [secret] });
      try {
        // Die .eml enthält den Anhang: Mail und Anhänge fallen gemeinsam weg
        expect(await ids(m)).toEqual([from.id, cc.id].sort());
        for (const id of [to.id, ...to.files]) expect(await status(m, `/api/dokumente/${id}/datei`)).toBe(404);
        expect(await get(m, "/api/tags")).toEqual([]);
      } finally {
        await organize(tagged, { tagsWeg: [secret] });
      }
    }
  });

  it("gilt zusätzlich zum übrigen Sichtbereich und nur für diesen Zugang", async () => {
    await organize(letter, { tagsHinzu: [project] });
    const plus = await employee("mia-plus@example.org", { tags: [project], mailadressen: ["mia@example.org"] });
    expect(await ids(plus)).toEqual([...own(), letter].sort());
    // Ohne Adresse bleibt alles, wie es war: ein leerer Sichtbereich zeigt alles, einer mit Tag nur diesen
    expect(await ids(await employee("leer@example.org", {}))).toEqual(await ids(owner));
    expect(await ids(await employee("tag@example.org", { tags: [project] }))).toEqual([letter]);
  });

  it("zählt weder Empfänger aus dem Umschlag noch ein unbekanntes Cc", async () => {
    await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      await tx`insert into mail_zustellungen (dokument_id, umschlag_von, umschlag_an)
               values (${foreign.id}, 'chef@example.org', ${["mia@example.org"]})`;
    });
    expect(await ids(mia)).toEqual(own());
    // Wie eine Mail von vor der Spalte kopie
    const [old] = await t.sql.begin(async (tx) => {
      await tx`select set_config('belegt.actor', 'test', true)`;
      const doc = await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
        values (${"a".repeat(64)}, 1, 'message/rfc822', 'alt.eml', 'mail') returning id`;
      await tx`insert into mails (dokument_id, verweise, von, an, betreff, text)
        values (${doc[0]!.id}, ${[]}, 'chef@example.org', ${["tom@example.org"]}, 'Alt', '')`;
      return doc;
    });
    expect(await status(mia, `/api/dokumente/${old!.id}`)).toBe(404);
    expect(await ids(await employee("tom@example.org", only("tom@example.org")))).toContain(old!.id);
  });

  it("lässt mit dem Recht bearbeiten eigene Mails ordnen, fremde nicht, und nichts aus der Sicht schieben", async () => {
    const m = await employee("mia-edit@example.org", only("mia@example.org", { ohneTags: [secret] }), "bearbeiten");
    expect((await organize(from.id, { tagsHinzu: [project] }, m)).status).toBe(200);
    // Jetzt kommt der Tag an einer eigenen Mail vor
    expect((await get(m, "/api/tags")).map((x: { id: string; anzahl: number }) => [x.id, x.anzahl])).toEqual([
      [project, 1],
    ]);
    expect((await organize(from.id, { tagsHinzu: [secret] }, m)).status).toBe(409);
    expect((await organize(foreign.id, { tagsHinzu: [project] }, m)).status).toBe(404);
    const bulk = json({ ids: [from.id, foreign.id], tagsHinzu: [project] });
    expect((await as(m)("/api/dokumente/sammeln", bulk)).status).toBe(404);
    expect((await as(m)(`/api/dokumente/${to.id}/vorschlag`)).status).toBe(200);
    await organize(from.id, { tagsWeg: [project] });
  });

  it("prüft die Adressen, lässt sie nur den Inhaber ändern und schreibt jede Änderung ins Protokoll", async () => {
    const invite = (sichtbereich: unknown) =>
      as(owner)("/api/einladungen", json({ rolle: "mitarbeiter", recht: "lesen", sichtbereich }));
    for (const bad of [
      { mailadressen: ["example.org"] },
      { mailadressen: Array.from({ length: 51 }, (_, i) => `a${i}@example.org`) },
      { nurEigeneMails: true },
      only("mia@example.org", { tags: [project] }),
      only("mia@example.org", { ohneOrdnung: true }),
    ])
      expect((await invite(bad)).status, JSON.stringify(bad)).toBe(400);

    const m = await employee("wechsel@example.org", only("wechsel@example.org"));
    expect(await ids(m)).toEqual([]);
    const { zugaenge } = await get(owner, "/api/zugaenge");
    const id = zugaenge.find((z: { email: string }) => z.email === "wechsel@example.org").id as string;
    const change = json({ recht: "lesen", sichtbereich: only(" KUNDE@example.net") }, "PATCH");
    expect((await as(m)(`/api/zugaenge/${id}`, change)).status).toBe(403);
    expect((await as(owner)(`/api/zugaenge/${id}`, change)).status).toBe(200);
    expect(await ids(m)).toEqual([from.id]);
    const [entry] = await t.sql`
      select actor, old_value -> 'sichtbereich' -> 'mailadressen' as old, new_value -> 'sichtbereich' -> 'mailadressen' as new
        from audit_log where table_name = 'user' and action = 'UPDATE' and row_id = ${id} order by seq desc limit 1`;
    expect(entry).toEqual({
      actor: "nutzer:anna@example.org",
      old: ["wechsel@example.org"],
      new: ["kunde@example.net"],
    });
    const { abschnitte } = await get(owner, "/api/verfahrensdoku");
    const access = abschnitte.find((a: { titel: string }) => a.titel.startsWith("6.")) as { liste: string[] };
    expect(access.liste).toContainEqual(
      expect.stringMatching(
        /^wechsel@example\.org: .*sieht nur Mails von oder an „kunde@example\.net“ mit ihren Anhängen, seit /,
      ),
    );
  });
});
