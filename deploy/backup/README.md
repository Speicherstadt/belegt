# belegt-backup

Backup für [Belegt](https://github.com/Speicherstadt/belegt), das selbst gehostete Dokumentenarchiv: ein Dump der Datenbank
(`pg_dump`, custom format, mit Prüfsumme) und die Originale, verschlüsselt mit [restic](https://restic.net). Der
Test-Restore spielt eine Sicherung in eine Wegwerf-Datenbank ein und prüft sie mit der Prüfung von Belegt: Hash-Kette,
Kopf, Siegel und jedes Original gegen seinen Hash. Basis ist das gemeinsame Backup-Image der Speicherstadt
([`images/backup`](https://github.com/Speicherstadt/bausteine/tree/main/images/backup)) mit Zeitplan, Sperre,
Aufbewahrung, Statusdatei und Test-Restore; dazu kommen die Programme von PostgreSQL 16 bis 19, Bun mit der Prüfung von
Belegt und Belegts Skripte in `/opt/belegt-backup`:

| Skript | |
| --- | --- |
| `ablegen` | Dump mit Prüfsumme in der Version der Datenbank, ohne die Einträge des Zugriffsprotokolls, und der Ort der Originale (oder `s3`) |
| `pruefen` | Test-Restore: Dump gegen die Prüfsumme, in eine Wegwerf-Datenbank, die Prüfung von Belegt mit allen Originalen aus dem Snapshot, Kopf der Kette gegen die laufende Datenbank |
| `einspielen` | Sicherung prüfen, dann Datenbank und Originale ersetzen; bei Befunden nur mit `--trotz-befunden`; heile Originale ersetzt es nie durch beschädigte |
| `melden` | Jeden Lauf in die Tabelle `backup_status` eintragen (Startseite, „Prüfung“, Verfahrensdokumentation) |

- Compose: Profil `backup` in [`deploy/compose.yml`](https://github.com/Speicherstadt/belegt/blob/main/deploy/compose.yml), sichert täglich um `BACKUP_TIME` (Standard 03:15).
- Aufbewahrung: 14 tägliche, 24 monatliche und 11 jährliche Stände (10 Jahre für Bücher und Aufzeichnungen, § 147 Abs. 3 AO).
- Ziel standardmäßig das Volume unter `/backups`, mit `RESTIC_REPOSITORY` (`sftp:…`, `s3:…`, `rest:…`, `rclone:<abschnitt>:<pfad>`) ein zweites System.
- Liegen die Originale in S3 mit Object Lock (`S3_ENDPUNKT`), sichert es nur die Datenbank.

| Befehl | |
| --- | --- |
| (keiner) | Zeitplan: `backup.sh` täglich um `BACKUP_TIME` |
| `backup.sh` | Ein Backup jetzt; alle `RESTORE_CHECK_DAYS` Tage (Standard 7) folgt ein Test-Restore, nach einem gescheiterten beim nächsten Backup |
| `restore-check.sh` / `restore-check.sh <id>` | Test-Restore jetzt, ersetzt nichts |
| `restore.sh` | Verfügbare Stände anzeigen |
| `restore.sh latest` / `restore.sh <id>` | Sicherung prüfen, dann Datenbank und Originale ersetzen (Belegt vorher stoppen); bei Befunden nur mit `--trotz-befunden` |
| `backup-gesund` | Healthcheck: ungesund, wenn das letzte Backup fehlschlug oder seit zwei Tagen keins durchlief |

Die Tags folgen Belegt (`:latest`, `:0.2`, `:0.2.0`, `:next`). Einrichten und Wiederherstellen:
[Sichern und Wiederherstellen](https://belegt.store/sicherung.html#sichern).
