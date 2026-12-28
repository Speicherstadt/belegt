import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatenbank, testDatenbankUrl } from "../../server/test-db.ts";

/*
 * Belegts Skripte für das gemeinsame Backup-Image (deploy/backup: ablegen, pruefen, einspielen, melden) gegen den
 * Test-Postgres: echte pg_dump/pg_restore, echte Prüfung von Belegt (server/pruefung/cli.ts). Das Image selbst (restic,
 * Zeitplan, Sperre, Rückfrage, Statusdatei) hat seine Tests in Speicherstadt/bausteine; hier steht ein Snapshot als
 * Verzeichnis, und backup-holen holt daraus wie im Image. Den ganzen Ablauf mit echtem restic prüft die CI im Job
 * „Container bauen und starten“.
 */
const hatWerkzeuge = ["pg_dump", "pg_restore", "psql", "createdb", "dropdb", "sha256sum", "jq"].every(
  (p) => spawnSync("sh", ["-c", `command -v ${p}`]).status === 0,
);

describe.skipIf(!testDatenbankUrl || !hatWerkzeuge)(
  "Backup-Skripte von Belegt (Postgres)",
  { timeout: 120_000 },
  () => {
    const hier = import.meta.dirname;
    const wurzel = join(hier, "..", "..");
    let admin: postgres.Sql;
    let ordner: string;
    let env: Record<string, string>;
    let db: string;
    const ziel = `belegt_restore_ziel_${process.pid}`;

    const sha = (inhalt: string) => createHash("sha256").update(inhalt).digest("hex");
    const datei = (inhalt: string) => join(env.DOKUMENTE_DIR!, sha(inhalt).slice(0, 2), sha(inhalt));

    async function dokumentAnlegen(inhalt: string) {
      mkdirSync(join(env.DOKUMENTE_DIR!, sha(inhalt).slice(0, 2)), { recursive: true });
      writeFileSync(datei(inhalt), inhalt);
      await admin.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test:backup', true)`;
        await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
        values (${sha(inhalt)}, ${inhalt.length}, 'text/plain', 'beleg.txt', 'upload')`;
      });
    }

    function skript(name: string, args: string[] = [], extra: Record<string, string> = {}) {
      const r = spawnSync(join(hier, name), args, { env: { ...env, ...extra }, encoding: "utf8", timeout: 90_000 });
      return { status: r.status, aus: `${r.stdout}\n${r.stderr}`, stdout: r.stdout };
    }

    /** Wie ein Backup des Images: ablegen in den Stand, dann Stand und Originale als Snapshot unter <snapshot> */
    function sichern(extra: Record<string, string> = {}) {
      const snapshot = mkdtempSync(join(ordner, "snapshot-"));
      const stand = join(snapshot, "var/lib/belegt-backup/stand");
      mkdirSync(stand, { recursive: true });
      const r = skript("ablegen", [stand], extra);
      expect(r.status, r.aus).toBe(0);
      const ort = readFileSync(join(stand, "dokumente"), "utf8").trim();
      if (ort !== "s3") cpSync(ort, join(snapshot, ort), { recursive: true });
      return { snapshot, stand, original: (inhalt: string) => join(snapshot, datei(inhalt)) };
    }

    /** pruefen wie im Test-Restore des Images: BACKUP_SNAPSHOT gesetzt, backup-holen liest aus dem Snapshot */
    const pruefen = (s: { snapshot: string; stand: string }, extra: Record<string, string> = {}) =>
      skript("pruefen", [s.stand], { BACKUP_SNAPSHOT: "a1b2c3d4", SNAPSHOT_WURZEL: s.snapshot, ...extra });

    const status = () =>
      admin<
        {
          art: string;
          ok: boolean;
          meldung: string;
          ziel: string | null;
          zeitplan: string | null;
          snapshot: string | null;
        }[]
      >`
      select art, ok, meldung, ziel, zeitplan, snapshot from backup_status order by id`;

    beforeAll(async () => {
      admin = await testDatenbank();
      ordner = mkdtempSync(join(tmpdir(), "belegt-backup-"));
      const bin = join(ordner, "bin");
      mkdirSync(bin);
      // backup-holen des Images: legt <pfad> aus dem Snapshot unter <ziel><pfad> ab
      writeFileSync(
        join(bin, "backup-holen"),
        '#!/bin/sh\nset -e\nmkdir -p "$2$(dirname "$1")"\ncp -a "$SNAPSHOT_WURZEL$1" "$2$1"\n',
      );
      chmodSync(join(bin, "backup-holen"), 0o755);
      const u = new URL(testDatenbankUrl!);
      db = decodeURIComponent(u.pathname.slice(1));
      const dokumente = join(ordner, "dokumente");
      env = {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: ordner,
        TMPDIR: ordner,
        PGHOST: u.hostname,
        PGPORT: u.port || "5432",
        PGUSER: decodeURIComponent(u.username),
        PGPASSWORD: decodeURIComponent(u.password),
        PGDATABASE: db,
        DOKUMENTE_DIR: dokumente,
        BACKUP_PATHS: `?${dokumente}`,
        BELEGT_APP: wurzel,
        BACKUP_TIME: "03:15",
        RESTORE_CHECK_DAYS: "7",
        TZ: "Europe/Berlin",
      };
      mkdirSync(dokumente);
      await dokumentAnlegen("Rechnung 1");
      await dokumentAnlegen("Rechnung 2");
      // Ein Zugriffsprotokoll mit Einträgen: In keine Sicherung gehören sie (docs/zugriffsprotokoll.md#zugriffsprotokoll)
      await admin.begin(async (tx) => {
        await tx`select set_config('belegt.actor', 'test:backup', true)`;
        await tx`update zugriffsprotokoll_einstellungen set an = true, tage = 90`;
        await tx`insert into "user" (id, name, email, role) values ('u1', 'Mia', 'mia@example.org', 'steuerberatung')`;
        await tx`insert into zugriffe (art, dokument_id, user_id) select 'original', id, 'u1' from dokumente`;
      });
    });

    afterAll(async () => {
      if (admin) {
        await admin`drop database if exists ${admin(ziel)} with (force)`;
        await admin.end();
      }
      if (ordner) rmSync(ordner, { recursive: true, force: true });
    });

    describe("ablegen", () => {
      it("legt Dump, Prüfsumme und den Ort der Originale ab", () => {
        const { stand } = sichern();
        expect(readdirSync(stand).sort()).toEqual(["belegt.dump", "belegt.dump.sha256", "dokumente"]);
        expect(readFileSync(join(stand, "dokumente"), "utf8").trim()).toBe(env.DOKUMENTE_DIR);
      });

      it("legt bei Originalen in S3 nur den Dump ab und vermerkt s3", () => {
        const { stand, snapshot } = sichern({
          S3_ENDPUNKT: "https://s3.example",
          DOKUMENTE_DIR: join(ordner, "gibt-es-nicht"),
        });
        expect(readFileSync(join(stand, "dokumente"), "utf8").trim()).toBe("s3");
        expect(existsSync(join(snapshot, env.DOKUMENTE_DIR!))).toBe(false);
      });

      it("lässt die Einträge des Zugriffsprotokolls weg, nicht aber Tabelle und Einstellung", () => {
        const dump = join(sichern().stand, "belegt.dump");
        const inhalt = spawnSync("pg_restore", ["--list", dump], { env, encoding: "utf8" }).stdout;
        expect(inhalt).toMatch(/ TABLE public zugriffe /);
        expect(inhalt).toMatch(/ TABLE DATA public zugriffsprotokoll_einstellungen /);
        expect(inhalt).toMatch(/ TABLE DATA public dokumente /);
        expect(inhalt).not.toMatch(/ TABLE DATA public zugriffe /);
      });

      it("bricht ab, wenn die Originale fehlen oder BACKUP_PATHS sie nicht sichert", () => {
        const stand = mkdtempSync(join(ordner, "stand-"));
        const fehlt = skript("ablegen", [stand], { DOKUMENTE_DIR: join(ordner, "fehlt") });
        expect(fehlt.status).not.toBe(0);
        expect(fehlt.aus).toContain("Die Originale liegen nicht unter");
        const ohne = skript("ablegen", [stand], { BACKUP_PATHS: "/anderswo" });
        expect(ohne.status).not.toBe(0);
        expect(ohne.aus).toContain("stehen nicht in BACKUP_PATHS");
      });
    });

    describe("pruefen", () => {
      it("spielt den Stand in eine Wegwerf-Datenbank ein und prüft Kette, Siegel und jedes Original", async () => {
        const r = pruefen(sichern());
        expect(r.status, r.aus).toBe(0);
        const zusammenfassung = r.stdout.trim().split("\n").at(-1)!;
        expect(zusammenfassung).toContain("2 Dokumente");
        expect(zusammenfassung).toContain("2 Originale gegen ihren Hash geprüft");
        expect(zusammenfassung).toContain("gleich der laufenden Datenbank");
        expect(await admin`select datname from pg_database where datname like ${`${db}_restore_check%`}`).toEqual([]);
      });

      it("meldet ein verändertes Original in der Sicherung", () => {
        const s = sichern();
        writeFileSync(s.original("Rechnung 2"), "verändert");
        const r = pruefen(s);
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("Datei passt nicht zu ihrem Hash");
      });

      it("meldet ein fehlendes Original in der Sicherung", () => {
        const s = sichern();
        rmSync(s.original("Rechnung 1"));
        const r = pruefen(s);
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("Datei fehlt");
      });

      it("meldet einen Dump, der nicht zu seiner Prüfsumme passt", () => {
        const s = sichern();
        const dump = join(s.stand, "belegt.dump");
        writeFileSync(dump, Buffer.concat([readFileSync(dump), Buffer.from("x")]));
        const r = pruefen(s);
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("Prüfsumme");
      });

      it("verlangt S3_ENDPUNKT für einen Stand mit Originalen in S3", () => {
        const r = pruefen(sichern({ S3_ENDPUNKT: "https://s3.example" }));
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("S3_ENDPUNKT ist nicht gesetzt");
      });
    });

    describe("einspielen", () => {
      const zielDb = () => postgres(testDatenbankUrl!.replace(`/${db}`, `/${ziel}`), { max: 1, onnotice: () => {} });
      const einspielen = (s: { snapshot: string; stand: string }, dokumente: string, args: string[] = [], extra = {}) =>
        skript("einspielen", [s.stand, s.snapshot, ...args], {
          ...extra,
          PGDATABASE: ziel,
          DOKUMENTE_DIR: dokumente,
          DOKUMENTE_UID: String(process.getuid?.() ?? 0),
        });

      it("stellt Datenbank und Originale in eine frische Datenbank und ein leeres Verzeichnis wieder her", () => {
        const dokumente = join(ordner, "wiederhergestellt");
        const r = einspielen(sichern(), dokumente);
        expect(r.status, r.aus).toBe(0);
        expect(readFileSync(join(dokumente, sha("Rechnung 1").slice(0, 2), sha("Rechnung 1")), "utf8")).toBe(
          "Rechnung 1",
        );
        // Die wiederhergestellte Datenbank besteht die Prüfung von Belegt, Dateien eingeschlossen
        const pruefung = spawnSync("bun", [join(wurzel, "server/pruefung/cli.ts")], {
          env: { ...env, PGDATABASE: ziel, DOCUMENTS_DIR: dokumente },
          encoding: "utf8",
        });
        expect(pruefung.status, pruefung.stderr).toBe(0);
        expect(JSON.parse(pruefung.stdout)).toMatchObject({ ok: true, dokumente: 2, dateienGeprueft: 2 });
      });

      it("beginnt nach dem Einspielen mit leerem Zugriffsprotokoll und derselben Einstellung", async () => {
        const offen = zielDb();
        try {
          expect(await offen`select * from zugriffe`).toEqual([]);
          expect(await offen`select an, tage from zugriffsprotokoll_einstellungen`).toEqual([{ an: true, tage: 90 }]);
          await offen`insert into zugriffe (art, dokument_id, user_id) select 'original', id, 'u1' from dokumente`;
        } finally {
          await offen.end();
        }
      });

      it("ersetzt nichts, solange jemand mit der Datenbank verbunden ist", async () => {
        const offen = zielDb();
        try {
          await offen`select 1`;
          const r = einspielen(sichern(), join(ordner, "egal"));
          expect(r.status).not.toBe(0);
          expect(r.aus).toContain("noch Verbindungen offen");
          expect(existsSync(join(ordner, "egal"))).toBe(false);
        } finally {
          await offen.end();
        }
      });

      it("prüft die Sicherung vor dem Ersetzen und ersetzt bei Befunden nichts, außer mit --trotz-befunden", async () => {
        const s = sichern();
        writeFileSync(s.original("Rechnung 1"), "verändert");
        const vorher = zielDb();
        try {
          await vorher`select set_config('belegt.actor', 'test:restore', false)`;
          await vorher`update einstellungen set firma = 'Stand vor dem Restore'`;
        } finally {
          await vorher.end();
        }
        const dokumente = join(ordner, "nach-befund");
        const r = einspielen(s, dokumente);
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("Datei passt nicht zu ihrem Hash");
        expect(r.aus).toContain("nichts geändert");
        const danach = zielDb();
        try {
          expect(await danach`select firma from einstellungen`).toEqual([{ firma: "Stand vor dem Restore" }]);
        } finally {
          await danach.end();
        }
        expect(existsSync(dokumente) ? readdirSync(dokumente) : []).toEqual([]);
        expect(await admin`select datname from pg_database where datname = ${`${ziel}_restore`}`).toEqual([]);
        // Ausdrücklich trotzdem: etwa wenn nur ein Teil der Originale beschädigt ist
        const trotz = einspielen(s, dokumente, ["--trotz-befunden"]);
        expect(trotz.status, trotz.aus).toBe(0);
        expect(trotz.aus).toContain("Datei passt nicht zu ihrem Hash");
      });

      it("ändert nichts, wenn die Originale nicht auf den Datenträger passen", async () => {
        const s = sichern();
        const dokumente = join(ordner, "zu-klein");
        mkdirSync(join(dokumente, "aa"), { recursive: true });
        writeFileSync(join(dokumente, "aa", "alter Bestand"), "bleibt");
        const vorher = zielDb();
        try {
          await vorher`select set_config('belegt.actor', 'test:restore', false)`;
          await vorher`update einstellungen set firma = 'Stand vor dem vollen Datenträger'`;
        } finally {
          await vorher.end();
        }
        // cp wie auf einem vollen Datenträger: schreibt einen Teil und scheitert
        const bin = join(ordner, "voll");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "cp"),
          '#!/bin/sh\nfor ziel; do :; done\n[ -d "$ziel" ] || printf Rech > "$ziel"\necho "cp: No space left on device" >&2\nexit 1\n',
        );
        chmodSync(join(bin, "cp"), 0o755);
        const r = einspielen(s, dokumente, [], { PATH: `${bin}:${env.PATH}` });
        expect(r.status).not.toBe(0);
        expect(r.aus).toContain("nichts geändert");
        expect(readdirSync(dokumente)).toEqual(["aa"]);
        expect(readFileSync(join(dokumente, "aa", "alter Bestand"), "utf8")).toBe("bleibt");
        const danach = zielDb();
        try {
          expect(await danach`select firma from einstellungen`).toEqual([
            { firma: "Stand vor dem vollen Datenträger" },
          ]);
        } finally {
          await danach.end();
        }
        expect(await admin`select datname from pg_database where datname = ${`${ziel}_restore`}`).toEqual([]);
      });

      it("sammelt vor der Prüfung die Statistik der Datenbank, die ein Dump nicht enthält", async () => {
        const r = einspielen(sichern(), join(ordner, "statistik"));
        expect(r.status, r.aus).toBe(0);
        const danach = zielDb();
        try {
          expect(
            await danach`select tablename from pg_stats
            where schemaname = 'public' and tablename in ('audit_log', 'dokumente', 'seals') group by 1 order by 1`,
          ).toEqual([{ tablename: "audit_log" }, { tablename: "dokumente" }, { tablename: "seals" }]);
        } finally {
          await danach.end();
        }
      });

      it("prüft auch, wenn sich die Statistik nicht sammeln lässt", () => {
        const bin = join(ordner, "ohne-analyze");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "psql"),
          '#!/bin/bash\ncase "$*" in *ANALYZE*) echo "ERROR: No space left on device" >&2; exit 3 ;; esac\n' +
            `PATH='${env.PATH}' exec psql "$@"\n`,
          { mode: 0o755 },
        );
        const r = einspielen(sichern(), join(ordner, "ohne-statistik"), [], { PATH: `${bin}:${env.PATH}` });
        expect(r.status, r.aus).toBe(0);
        expect(r.aus).toContain("ließ sich nicht sammeln");
        expect(r.aus).toContain("2 Originale gegen ihren Hash geprüft");
      });

      it("behält mit --trotz-befunden heile Originale, die in der Sicherung beschädigt sind oder fehlen", () => {
        const s = sichern();
        const dokumente = join(ordner, "heil");
        cpSync(env.DOKUMENTE_DIR!, dokumente, { recursive: true });
        const hier = (inhalt: string) => join(dokumente, sha(inhalt).slice(0, 2), sha(inhalt));
        writeFileSync(s.original("Rechnung 1"), "verändert");
        rmSync(s.original("Rechnung 2"));
        mkdirSync(join(dokumente, "ff"), { recursive: true });
        writeFileSync(join(dokumente, "ff", "f".repeat(64)), "nach der Sicherung dazugekommen");
        const r = einspielen(s, dokumente, ["--trotz-befunden"]);
        expect(r.status, r.aus).toBe(0);
        expect(["Rechnung 1", "Rechnung 2"].map((x) => readFileSync(hier(x), "utf8"))).toEqual([
          "Rechnung 1",
          "Rechnung 2",
        ]);
        expect(r.aus).toContain("bleibt");
        // Was die Sicherung nicht kennt, ist wie bisher weg, und nichts Vorläufiges bleibt liegen
        expect(readdirSync(dokumente).sort()).toEqual(
          [...new Set(["Rechnung 1", "Rechnung 2"].map((x) => sha(x).slice(0, 2)))].sort(),
        );
      });

      it("holt ein hier beschädigtes Original aus der Sicherung", () => {
        const s = sichern();
        const dokumente = join(ordner, "hier-kaputt");
        cpSync(env.DOKUMENTE_DIR!, dokumente, { recursive: true });
        const hier = join(dokumente, sha("Rechnung 1").slice(0, 2), sha("Rechnung 1"));
        writeFileSync(hier, "verändert");
        const r = einspielen(s, dokumente);
        expect(r.status, r.aus).toBe(0);
        expect(readFileSync(hier, "utf8")).toBe("Rechnung 1");
      });

      it.each([
        ["eine Verknüpfung ist", (ort: string) => ort.replace(/echt$/, "verknuepfung")],
        ["mit einem Schrägstrich endet", (ort: string) => `${ort}/`],
      ])("stellt auch wieder her, wenn DOKUMENTE_DIR %s", (_, angabe) => {
        const dokumente = join(mkdtempSync(join(ordner, "ort-")), "echt");
        symlinkSync(dokumente, dokumente.replace(/echt$/, "verknuepfung"));
        cpSync(env.DOKUMENTE_DIR!, dokumente, { recursive: true });
        const hier = (inhalt: string) => join(dokumente, sha(inhalt).slice(0, 2), sha(inhalt));
        writeFileSync(hier("Rechnung 1"), "verändert");
        rmSync(hier("Rechnung 2"));
        mkdirSync(join(dokumente, "ff"), { recursive: true });
        writeFileSync(join(dokumente, "ff", "f".repeat(64)), "nach der Sicherung dazugekommen");
        const r = einspielen(sichern(), angabe(dokumente));
        expect(r.status, r.aus).toBe(0);
        expect(r.aus).not.toContain("bleibt");
        expect(["Rechnung 1", "Rechnung 2"].map((x) => readFileSync(hier(x), "utf8"))).toEqual([
          "Rechnung 1",
          "Rechnung 2",
        ]);
        expect(existsSync(join(dokumente, "ff"))).toBe(false);
        expect(existsSync(join(dokumente, ".restore"))).toBe(false);
        expect(readdirSync(angabe(dokumente))).toEqual(readdirSync(dokumente));
      });

      it("gibt neuen Ordnern die Rechte aus der Sicherung", () => {
        const s = sichern();
        const erster = sha("Rechnung 1").slice(0, 2);
        chmodSync(join(s.snapshot, env.DOKUMENTE_DIR!), 0o750);
        chmodSync(join(s.snapshot, env.DOKUMENTE_DIR!, erster), 0o750);
        const dokumente = join(ordner, "rechte");
        const r = einspielen(s, dokumente);
        expect(r.status, r.aus).toBe(0);
        expect([dokumente, join(dokumente, erster)].map((d) => statSync(d).mode & 0o777)).toEqual([0o750, 0o750]);
      });

      it("spielt auch einen Snapshot von vor dem gemeinsamen Image ein (Dump unter stage)", () => {
        const s = sichern();
        cpSync(s.stand, join(s.snapshot, "var/lib/belegt-backup/stage"), { recursive: true });
        rmSync(s.stand, { recursive: true });
        const dokumente = join(ordner, "aus-altem-snapshot");
        const r = einspielen(s, dokumente);
        expect(r.status, r.aus).toBe(0);
        expect(existsSync(join(dokumente, sha("Rechnung 2").slice(0, 2), sha("Rechnung 2")))).toBe(true);
      });
    });

    describe("melden", () => {
      const statusdatei = (inhalt: object) => {
        const pfad = join(ordner, `status-${Math.random().toString(36).slice(2)}.json`);
        writeFileSync(
          pfad,
          JSON.stringify({ format: 1, enabled: true, target: "rest:https://backup.example/belegt", ...inhalt }),
        );
        return pfad;
      };
      const lauf = { start: "2026-12-07T02:15:00Z", end: "2026-12-07T02:15:40Z", durationSeconds: 40 };
      const zeitplan = "täglich um 03:15, Test-Restore alle 7 Tage";
      const ziel = "rest:https://backup.example/belegt";
      // backup_status darf nur ergänzt werden: verglichen werden die Zeilen, die ein Test hinzufügt
      const neue = async (vorher: number) => (await status()).slice(vorher);

      it("trägt Backup und Test-Restore mit Ziel, Zeitplan und Akteur ein, wie bisher formuliert", async () => {
        const vorher = (await status()).length;
        const pruefung = "2 Dokumente, Kette bis Nr. 7 gleich der laufenden Datenbank, 5% der Daten gelesen";
        const datei = statusdatei({
          lastRun: { ...lauf, ok: true, sizeBytes: 1234, snapshot: "a1b2c3d4", message: "3 Dateien" },
          lastRestoreCheck: { ...lauf, ok: true, snapshot: "a1b2c3d4", message: pruefung },
        });
        expect(skript("melden", [datei, "backup"]).status).toBe(0);
        expect(skript("melden", [datei, "restore_check"]).status).toBe(0);
        expect(await neue(vorher)).toEqual([
          { art: "backup", ok: true, meldung: "Datenbank und 3 Dateien", ziel, zeitplan, snapshot: "a1b2c3d4" },
          { art: "restore_check", ok: true, meldung: pruefung, ziel, zeitplan, snapshot: "a1b2c3d4" },
        ]);
        expect(await admin`select actor from audit_log where table_name = 'backup_status'`).toContainEqual({
          actor: "backup",
        });
      });

      it("nennt bei Originalen in S3 nur die Datenbank und trägt einen Fehlschlag mit seiner Meldung ein", async () => {
        const vorher = (await status()).length;
        const gut = statusdatei({
          lastRun: { ...lauf, ok: true, sizeBytes: 1, snapshot: "a1b2c3d4", message: "1 Dateien" },
        });
        expect(skript("melden", [gut, "backup"], { S3_ENDPUNKT: "https://s3.example" }).status).toBe(0);
        const schlecht = statusdatei({
          lastRun: {
            ...lauf,
            ok: false,
            sizeBytes: null,
            snapshot: null,
            message: "Die Originale liegen nicht unter /x",
          },
        });
        expect(skript("melden", [schlecht, "backup"]).status).toBe(0);
        expect((await neue(vorher)).map((z) => [z.ok, z.meldung])).toEqual([
          [true, "Datenbank; Originale im S3-Bucket mit Object Lock"],
          [false, "Die Originale liegen nicht unter /x"],
        ]);
      });

      it("nimmt Meldungen mit Anführungszeichen und SQL wörtlich", async () => {
        const vorher = (await status()).length;
        const meldung = "it's '); DROP TABLE backup_status; -- und :'art'";
        const datei = statusdatei({ lastRestoreCheck: { ...lauf, ok: false, snapshot: "a1b2c3d4", message: meldung } });
        expect(skript("melden", [datei, "restore_check"]).status).toBe(0);
        expect((await neue(vorher)).map((z) => z.meldung)).toEqual([meldung]);
      });
    });

    // Nach den Tests, die zwei Dokumente zählen: legt ein drittes in der laufenden Datenbank an
    it("pruefen verlangt, dass der Kopf der Kette im Backup als derselbe Eintrag in der laufenden Datenbank steht", async () => {
      // Eine abgezweigte Datenbank: gleicher Anfang der Kette, danach ein eigener Eintrag
      const anderswo = `${db}_abzweig`;
      await admin`drop database if exists ${admin(anderswo)} with (force)`;
      await admin`create database ${admin(anderswo)}`;
      try {
        const einspielen = spawnSync(
          "pg_restore",
          ["--no-owner", "--no-acl", "--exit-on-error", `--dbname=${anderswo}`, join(sichern().stand, "belegt.dump")],
          { env, encoding: "utf8" },
        );
        expect(einspielen.status, einspielen.stderr).toBe(0);
        const fremd = "Fremder Beleg";
        mkdirSync(join(env.DOKUMENTE_DIR!, sha(fremd).slice(0, 2)), { recursive: true });
        writeFileSync(datei(fremd), fremd);
        const abzweig = postgres(testDatenbankUrl!.replace(`/${db}`, `/${anderswo}`), { max: 1, onnotice: () => {} });
        try {
          await abzweig.begin(async (tx) => {
            await tx`select set_config('belegt.actor', 'test:backup', true)`;
            await tx`insert into dokumente (sha256, groesse, mime_type, dateiname, quelle)
            values (${sha(fremd)}, ${fremd.length}, 'text/plain', 'beleg.txt', 'upload')`;
          });
        } finally {
          await abzweig.end();
        }
        const ausAbzweig = sichern({ PGDATABASE: anderswo });

        // Der Kopf aus dem Backup fehlt in der laufenden Datenbank
        const fehlt = pruefen(ausAbzweig);
        expect(fehlt.status, fehlt.aus).not.toBe(0);
        expect(fehlt.aus).toContain("fehlt in der laufenden Datenbank");

        // Dieselbe Nummer, aber ein anderer Eintrag
        await dokumentAnlegen("Rechnung 3");
        const anders = pruefen(ausAbzweig);
        expect(anders.status, anders.aus).not.toBe(0);
        expect(anders.aus).toContain("anderen Hash als in der laufenden Datenbank");
      } finally {
        await admin`drop database if exists ${admin(anderswo)} with (force)`;
      }
    });

    // Zuletzt: verändert eine Zeile an den Triggern vorbei
    it("pruefen meldet eine an den Triggern vorbei veränderte Zeile", async () => {
      // Eine Manipulation mit Superuser-Rechten, wie sie nur der Betreiber könnte
      const vorher = await admin<{ dateiname: string }[]>`select dateiname from dokumente limit 1`;
      await admin.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update dokumente set dateiname = 'gefaelscht.txt' where dateiname = ${vorher[0]!.dateiname}`;
      });
      const r = pruefen(sichern());
      expect(r.status).not.toBe(0);
      expect(r.aus).toContain("Tabellen weichen vom Dokument ab");
    });
  },
);
