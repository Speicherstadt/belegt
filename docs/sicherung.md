---
title: "Archiv sichern und wiederherstellen"
description: >-
  Tägliche Sicherung mit restic, Test-Restore und Wiederherstellung: Was du sichern musst, wohin und wie du den Stand zurückspielst.
---

# Sichern und Wiederherstellen { #sichern }

Zu sichern sind die Datenbank, das Volume `dokumente` (Originale unter ihrem SHA-256) und `.env`. Mit S3 sicherst du den
Bucket, etwa mit Replikation in einen zweiten.

!!! warning "Ohne die Schlüssel ist nichts zu entschlüsseln"
    Ohne `BELEGT_SCHLUESSEL` lassen sich Postfach-Passwörter und Webhook-Geheimnisse nicht mehr entschlüsseln, ohne
    `S3_SCHLUESSEL` die verschlüsselten Originale im Bucket nicht.

## Tägliche Sicherung einschalten

1. Setz `RESTIC_PASSWORD` in `.env` ([Befehl](betrieb.md#geheimnisse)) und bewahre es an einem zweiten Ort auf.
2. Starte den Backup-Container (`tristanteu/belegt-backup`, aus `deploy/backup`):

    ```bash
    docker compose --profile backup up -d
    docker compose exec backup backup.sh   # eine Sicherung jetzt, etwa vor einem Update
    ```

Er sichert täglich um `BACKUP_TIME` (Standard 03:15) die Datenbank mit `pg_dump` (custom format, mit Prüfsumme) und die
Originale, verschlüsselt mit [restic](https://restic.net). Mit S3 nur die Datenbank; die Dateien liegen im Bucket mit
Object Lock.

## Ziel wählen

Vorgabe ist das Volume `backups`. Besser ein zweites System über `RESTIC_REPOSITORY`:

| Ziel | Angabe |
| --- | --- |
| SFTP | `sftp:…` |
| S3 | `s3:…` mit `AWS_ACCESS_KEY_ID` und `AWS_SECRET_ACCESS_KEY` |
| REST-Server | `rest:…` |
| WebDAV, OneDrive, SMB und andere über [rclone](https://rclone.org) | `rclone:<abschnitt>:<pfad>`, Konfiguration unter `/var/lib/belegt-backup/rclone.conf`, Modus 600 |

Aufbewahrt werden 14 tägliche, 24 monatliche und 11 jährliche Stände. Mehrere Instanzen in einem Repository brauchen je
einen eigenen `BACKUP_HOST`.

## Test-Restore

Alle `RESTORE_CHECK_DAYS` Tage (Standard 7, `0` schaltet ab) spielt der Container den Stand in eine Wegwerf-Datenbank
ein und prüft ihn mit der Prüfung von Belegt.

- **Geprüft:** Hash-Kette, Kopf, Siegel und jedes Original gegen seinen Hash (bei S3 die Dateien im Bucket). Der Kopf muss in der laufenden Datenbank stehen.
- **Von Hand:** `docker compose exec backup restore-check.sh` (oder mit einer Snapshot-ID).
- **Platz:** kurz für eine zweite Kopie der Datenbank und den Snapshot im Container.

## Ergebnis ablesen

Ergebnis und Fehler stehen auf der Startseite unter „Betrieb“, unter „Prüfung“ und in der
[Verfahrensdokumentation](verfahrensdoku.md) mit Ziel, Rhythmus und letztem Test.

- **Ungesund** ist der Container, wenn die letzte Sicherung fehlschlug oder zwei Tage keine durchlief.
- **Protokoll:** Die Tabelle `backup_status` wird nur ergänzt, mit Audit-Log; die App kann sie nur lesen.
- **Mail:** [Benachrichtigungen](benachrichtigungen.md) melden fehlgeschlagene und ausbleibende Sicherungen.

## Wiederherstellen

!!! danger "Ersetzt Datenbank und Originale vollständig"
    Auch durch einen älteren Stand. Gibt es die Datenbank nicht mehr (neuer Server), legt `restore` sie an.

    **Neuer Server:** Leg zuerst die Rolle `belegt_app` an ([Getrennte Datenbankrollen](absicherung.md#getrennte-datenbankrollen)).

```bash
docker compose stop server worker smtp
docker compose run --rm restore          # verfügbare Stände
docker compose run --rm restore latest   # oder eine Snapshot-ID, fragt nach „ja“
docker compose up -d
```

Danach unter **Prüfung** mit „Auch alle Dateien prüfen“ prüfen. Text, Vorschau und durchsuchbares PDF, die wegen einer
fehlenden oder beschädigten Datei ausblieben, erzeugt der Worker nach dem Start neu, im Betrieb innerhalb einer Stunde.

### Was vor dem Ersetzen geprüft wird

- **Probelauf:** `restore` spielt die Sicherung in eine eigene Datenbank ein und prüft sie wie der Test-Restore. Meldet die Prüfung etwas, bleibt alles, wie es war.
- **Platz:** Die Originale kommen zuerst neben die bisherigen; das Volume `dokumente` braucht Platz für alles Fehlende und Andere. Reicht er nicht, ändert sich nichts.
- **Trotz Befunden:** Gibt es keine bessere Sicherung, stellt `restore latest --trotz-befunden` wieder her. Ein hier heiles Original, das in der Sicherung beschädigt ist oder fehlt, bleibt.
- **Rollen:** Der Start danach vergibt die Rechte der App-Rolle neu.

## Ohne den Container

Von Hand geht es auch, dann ohne Test-Restore und ohne Eintrag in der App:

```bash
docker compose exec -T postgres pg_dump -U belegt -Fc --exclude-table-data=public.zugriffe belegt > belegt.dump
```

Die Einträge des [Zugriffsprotokolls](zugriffsprotokoll.md) fehlen in beiden Fällen, damit sie nicht länger liegen als
ihre Frist; nach dem Wiederherstellen ist es leer. Kopien des Volumes oder der Maschine und `pg_basebackup` enthalten sie.

## Vor dem Echtbetrieb beschreiben

- **Wartezeit:** Löscht Belegt Mails im Postfach ([Nach dem Abholen](mail-aktionen.md#nach-dem-abholen)), wähle sie länger als den Abstand zwischen zwei Sicherungen.
- **Verfahrensdokumentation › Angaben:** wer die Wiederherstellung prüft und wo das Passwort liegt.
