ORIGINALS = "/var/lib/belegt/dokumente"
BACKUP = "/var/backup/belegt"

with subtest("Einrichten und ein Dokument hochladen"):
    set_up()
    machine.succeed("echo 'Rechnung Nummer 1' > /root/rechnung.txt")
    print(upload("/root/rechnung.txt"))
    assert sql("select count(*) from dokumente") == "1"
    sha = machine.succeed("sha256sum /root/rechnung.txt | cut -d' ' -f1").strip()
    machine.succeed(f"test -f {ORIGINALS}/{sha[:2]}/{sha}")

with subtest("Ohne Zeitplan: Es läuft erst als Voraussetzung des Backups"):
    machine.fail(f"test -e {BACKUP}/stand")
    machine.fail("systemctl list-timers --all | grep belegt")
    machine.succeed("systemctl start restic-ersatz.service")
    machine.succeed("cd /root/kopie/stand && sha256sum -c belegt.dump.sha256")
    machine.succeed(f"cmp /root/rechnung.txt /root/kopie/originale/{sha[:2]}/{sha}")
    assert machine.succeed(f"stat -c '%U %a' {BACKUP}").strip() == "belegt 700"

with subtest("Verknüpfungen aus dem Archiv landen nicht im Backup, Gelöschtes verschwindet"):
    machine.succeed(f"ln -s /etc/shadow {ORIGINALS}/falle && chown -h belegt_app {ORIGINALS}/falle")
    machine.succeed(f"runuser -u belegt -- touch {BACKUP}/originale/alt")
    machine.succeed("systemctl start belegt-backup.service")
    machine.fail(f"test -L {BACKUP}/originale/falle || test -e {BACKUP}/originale/alt")
    machine.succeed(f"rm {ORIGINALS}/falle")

with subtest("Ein Fehler hält das Backup auf"):
    machine.succeed("systemctl stop restic-ersatz; rm -rf /root/kopie")
    machine.succeed(f"mv {ORIGINALS} {ORIGINALS}.weg")
    machine.fail("systemctl start restic-ersatz.service")
    machine.fail("test -e /root/kopie")
    machine.succeed(f"mv {ORIGINALS}.weg {ORIGINALS}")
    machine.succeed(f"test -f {BACKUP}/stand/belegt.dump")

with subtest("Einspielen nur mit Bestätigung"):
    machine.fail("systemctl start belegt-restore.service")
    machine.fail("echo nein | belegt-restore")
    machine.succeed("systemctl is-active belegt-server")

with subtest("Datenbank und Originale verloren, dann eingespielt"):
    machine.succeed("systemctl stop belegt-migrate.service")
    machine.succeed(f"rm -rf {ORIGINALS}/{sha[:2]}")
    sql("drop database belegt", db="postgres")
    sql("create database belegt owner belegt", db="postgres")
    print(machine.succeed("echo ja | belegt-restore 2>&1"))
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:3000/api/status | grep '\"eingerichtet\":true'", timeout=60)
    assert sql("select count(*) from dokumente") == "1"
    assert sql("select tableowner from pg_tables where tablename = 'dokumente'") == "belegt"
    machine.succeed(f"cmp /root/rechnung.txt {ORIGINALS}/{sha[:2]}/{sha}")
    assert machine.succeed(f"stat -c '%U:%G %a' {ORIGINALS}/{sha[:2]}/{sha}").strip() == "belegt_app:belegt 640"
    machine.fail("test -e /run/belegt-restore-bestaetigt")

with subtest("Danach arbeitet alles weiter"):
    machine.succeed("echo 'Rechnung Nummer 2' > /root/rechnung.txt")
    print(upload("/root/rechnung.txt"))
    assert sql("select count(*) from dokumente") == "2"
    machine.succeed("systemctl start belegt-backup.service")
