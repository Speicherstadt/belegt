def inside(unit, command):
    """Führt einen Befehl in Namensräumen und Wurzelverzeichnis eines laufenden Dienstes aus, als dessen Benutzer"""
    pid = machine.succeed(f"systemctl show -P MainPID {unit}").strip()
    uid = machine.succeed("id -u belegt_app").strip()
    gid = machine.succeed("id -g belegt_app").strip()
    return f"nsenter --target {pid} --mount --net --ipc --root --wd=/ --setgid {gid} --setuid {uid} -- {command}"


# Der Weg, auf dem ein Programm von Belegt selbst hinauskäme: bun aus dem Dienst
bun = machine.succeed("systemctl show -P ExecStart belegt-server | grep -oE '/nix/store/[^ ;]+/bin/bun' | head -1").strip()


def connects(host, port):
    return (
        f"{bun} -e 'require(\"net\").connect({port}, \"{host}\")"
        ".on(\"connect\", () => process.exit(0)).on(\"error\", (e) => { console.error(e.code); process.exit(1) });"
        "setTimeout(() => process.exit(2), 3000)'"
    )


lan = machine.succeed("ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -1").strip()

with subtest("Gegenprobe: Vom Rechner aus sind die Ziele erreichbar"):
    machine.wait_for_open_port(8099)
    machine.succeed(connects("127.0.0.1", 8099))
    machine.succeed(connects(lan, 8099))

with subtest("Kein Weg ins Netz, auch nicht zu localhost"):
    for unit in ["belegt-server", "belegt-worker"]:
        for host in ["127.0.0.1", lan]:
            print(machine.fail(inside(unit, connects(host, 8099)) + " 2>&1"))
        assert machine.succeed(inside(unit, f"{bun} -e 'console.log(Object.keys(require(\"os\").networkInterfaces()).join())'")).strip() == "lo"

with subtest("Der Port ist nur auf 127.0.0.1 offen"):
    machine.fail(f"curl -fsS --max-time 3 http://{lan}:3000/healthz")

# Alle Sockets, die ein Dienst in seinem Wurzelverzeichnis sieht
SOCKETS = """
const fs = require("fs");
const read = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const walk = (d) => read(d).flatMap((e) => e.isDirectory() ? walk(d + "/" + e.name) : e.isSocket() ? [d + "/" + e.name] : []);
console.log(["/run", "/tmp", "/var", "/dev", "/etc"].flatMap(walk).join());
"""

with subtest("Kein Blick auf die Dateien des Rechners"):
    for unit in ["belegt-server", "belegt-worker"]:
        listing = machine.succeed(inside(unit, f"{bun} -e 'const f = require(\"fs\"); console.log(JSON.stringify([f.readdirSync(\"/\"), f.existsSync(\"/etc/belegt.env\"), f.existsSync(\"/etc/passwd\"), f.existsSync(\"/home\")]))'"))
        print(listing)
        assert listing.strip().endswith("false,false,false]"), listing
        # Der einzige Socket nach außen ist der von Postgres
        sockets = machine.succeed(inside(unit, f"{bun} -e '{SOCKETS}'")).strip()
        print(sockets)
        assert sockets == "/run/postgresql/.s.PGSQL.5432", sockets
        machine.fail(inside(unit, f"{bun} -e 'require(\"fs\").writeFileSync(\"/nix/store/x\", \"\")'"))

with subtest("Kein root, keine Rechte"):
    for unit in ["belegt-server", "belegt-worker"]:
        pid = machine.succeed(f"systemctl show -P MainPID {unit}").strip()
        status = machine.succeed(f"cat /proc/{pid}/status")
        assert "NoNewPrivs:\t1" in status and "CapEff:\t0000000000000000" in status and "CapBnd:\t0000000000000000" in status, status
        assert machine.succeed(f"stat -c %U /proc/{pid}/root/var/lib/belegt").strip() == "belegt_app"

with subtest("In Postgres nur die eigene Datenbank"):
    machine.succeed("runuser -u belegt_app -- psql -XAt -d belegt -c 'select 1'")
    machine.succeed("runuser -u belegt -- psql -XAt -d belegt -c 'select 1'")
    for user in ["belegt", "belegt_app"]:
        machine.fail(f"runuser -u {user} -- psql -XAt -d andere -c 'select 1'")
        for role in ["postgres", "andere"]:
            machine.fail(f"runuser -u {user} -- psql -XAt -U {role} -d belegt -c 'select 1'")
    machine.fail("runuser -u belegt_app -- psql -XAt -U belegt -d belegt -c 'select 1'")
    machine.fail("runuser -u belegt_app -- psql -XAt -d postgres -c 'select 1'")
    assert sql("select count(*) from pg_roles where rolname like 'belegt%' and (rolsuper or rolcreaterole or rolreplication or rolbypassrls)") == "0"

with subtest("Die App kann die Sperren nicht abschalten"):
    for command in ["ALTER TABLE dokumente DISABLE TRIGGER ALL", "TRUNCATE audit_log", "SET session_replication_role = replica"]:
        machine.fail(f"runuser -u belegt_app -- psql -XAt -v ON_ERROR_STOP=1 -d belegt -c '{command}'")
    machine.succeed("journalctl -u belegt-migrate | grep -q 'belegt_app ist eingeschränkt'")
    machine.fail("journalctl -u belegt-server -u belegt-worker | grep -E 'mehr Rechte als nötig|nicht vor Kindprozessen'")

with subtest("Texterkennung und PDF-Leser laufen in der Sandbox"):
    path = machine.succeed("systemctl show -P Environment belegt-worker | tr ' ' '\\n' | grep '^PATH=' | cut -d= -f2-").strip()
    app = machine.succeed("systemctl show -P WorkingDirectory belegt-worker").strip()
    machine.succeed(inside("belegt-worker", f"{bun} -e 'process.env.PATH = \"{path}\"; const r = require(\"child_process\").spawnSync(\"tesseract\", [\"--list-langs\"], {{ env: {{ PATH: \"{path}\" }} }}); process.exit(String(r.stdout).includes(\"deu\") ? 0 : 1)'"))
    machine.succeed(inside("belegt-worker", f"{bun} --no-install {app}/server/pdf/selbsttest.ts"))

with subtest("Der Worker liest Text aus Datei und Scan"):
    set_up()
    machine.succeed("echo 'Lieferschein 0815' > /root/text.txt")
    for path in ["/root/text.txt", "/etc/scan.png"]:
        upload(path)
    machine.wait_until_succeeds("test $(runuser -u postgres -- psql -XAt -d belegt -c 'select count(*) from inhalte') = 2", timeout=60)
    print(sql("select d.dateiname, d.mime_type, i.ocr, i.fehler, i.text from inhalte i join dokumente d on d.id = i.dokument_id"))
    assert sql("select count(*) from inhalte where fehler is not null") == "0"
    assert sql("select count(*) from inhalte where ocr and text like '%4711%'") == "1"

with subtest("Postgres startet neu, auch nach einem Absturz; Belegt findet es wieder"):
    machine.succeed("systemctl restart postgresql.service")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:3000/api/status", timeout=60)
    machine.succeed("systemctl kill --signal=KILL postgresql.service")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:3000/api/status", timeout=60)
    machine.wait_for_unit("belegt-worker.service")

print(machine.succeed("systemd-analyze security --no-pager belegt-server belegt-worker belegt-migrate belegt-backup belegt-restore belegt-proxy || true"))

with subtest("allowedAddresses gibt nur die genannte Adresse frei"):
    machine.succeed("/run/current-system/specialisation/freigabe/bin/switch-to-configuration test >&2")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:3000/api/status", timeout=60)
    for address in ["192.0.2.1", "192.0.2.2"]:
        machine.succeed(f"ip addr add {address}/32 dev lo")
        machine.succeed(connects(address, 8099))
    # Die Filter hängen an der Control Group des Dienstes, deshalb läuft die Probe darin
    for unit in ["belegt-server", "belegt-worker"]:
        machine.wait_for_unit(f"{unit}.service")
        cgroup = "/sys/fs/cgroup" + machine.succeed(f"systemctl show -P ControlGroup {unit}").strip()
        probe = lambda host: f"sh -c 'echo $$ > {cgroup}/cgroup.procs; exec \"$@\"' sh " + connects(host, 8099)
        machine.succeed(probe("192.0.2.1"))
        machine.fail(probe("192.0.2.2"))
        machine.fail(probe(lan))
    machine.fail(f"curl -fsS --max-time 3 http://{lan}:3000/healthz")
