---
title: "Absicherung: Datenbankrollen und PDF-Prozesse"
description: >-
  Wie Belegt sich schützt: eingeschränkte App-Rolle in PostgreSQL, fremde PDFs und Office-Dateien in eigenen Prozessen mit Speicher- und Zeitgrenze.
---

# Absicherung

Zwei Dinge begrenzen den Schaden: Die App arbeitet mit einer eingeschränkten Datenbankrolle, und fremde Dateien liest
sie nur in eigenen Prozessen.

## Getrennte Datenbankrollen { #getrennte-datenbankrollen }

Server, Worker und SMTP-Journal melden sich mit der Rolle `belegt_app` an (`DATABASE_URL`). Sie besitzt keine Tabelle,
hat keine Rechte als Superuser, für Rollen oder neue Datenbanken und kann deshalb weder Trigger abschalten noch Tabellen ändern, leeren oder `session_replication_role` setzen.

### Neue Installation

Setz `APP_DB_PASSWORD` in `.env`; Postgres legt die Rolle beim ersten Start mit leerem Volume an.

### Bestehende Installation

1. Erst [sichern](sicherung.md).
2. Die Rolle einmal anlegen; `createuser` fragt das Passwort zweimal, es muss zu `APP_DB_PASSWORD` passen.
3. `APP_DB_PASSWORD`, `DATABASE_URL` und `MIGRATION_DATABASE_URL` aus `compose.env.example` in `.env` übernehmen.

```bash
docker compose exec postgres createuser -U belegt --login --no-superuser --no-createdb --no-createrole --pwprompt belegt_app
docker compose up -d
```

Ohne die beiden Adressen läuft Belegt mit dem Eigentümer weiter; Log, Startseite und „Prüfung“ warnen.

??? note "Wann der Start abbricht"
    Mit `MIGRATION_DATABASE_URL` bricht er ab, wenn die App-Anmeldung
    zu viele Rechte hat (auch geerbte, etwa über `pg_write_all_data`), dieselbe wie die des Eigentümers ist, auf eine andere
    Datenbank zeigt oder mit `session_replication_role = replica` startet.

    - **Vorgaben:** Andere `ALTER ROLE … SET` der App-Rolle (etwa `search_path`) setzt der Migrationsschritt zurück; ohne ihn warnt „Prüfung“.
    - **Fehlt eine Migration** und ist nur die App-Anmeldung da, startet der Server nicht.

### Rechte der App

Nur der Migrationsschritt vor dem Start arbeitet als Eigentümer `belegt` (`MIGRATION_DATABASE_URL`) und vergibt die
Rechte jedes Mal neu.

| Tabellen | Rechte |
| --- | --- |
| Versiegelte ohne Festschreibungsspalte (Dokumente, Archivnummern, Einordnungen, Mails …), Freigaben, Postfach-Aktionen | lesen, einfügen |
| Audit-Log und Kette, Siegel und -formate, Mailtexte, `backup_status` | lesen |
| Alle anderen; Festschreibungen (etwa bestätigte Löschungen) prüfen die Trigger | lesen, einfügen, ändern, löschen |

??? note "Einzelheiten zu den Nur-Lese-Tabellen"
    - **Audit-Log, Kopf der Kette (`audit_chain`), Siegel** (`seals`, `seal_documents`, `seal_contents`) schreiben nur ihre Trigger mit den Rechten des Eigentümers.
    - **Formate der Siegel** (`seal_formats`) meldet nur eine Migration an.
    - **Text der Mails** (`mail_texts`) legen nur Trigger an und entfernen ihn mit der bestätigten Löschung.

**Nie** für die App: `TRUNCATE`, `TRIGGER`, eigene oder temporäre Objekte, die Nummern von Audit-Log und Siegeln, die
Anmelde-Funktionen der Migrationen und die schreibenden Trigger-Funktionen. Der Server bekommt die Eigentümeradresse
nicht (`server/start.sh`). Die wirksamen Rechte stehen unter **Prüfung › Datenbankzugriff** und in der
Verfahrensdokumentation.

!!! warning "Grenze der Trennung"
    Sie schützt vor einer übernommenen App, nicht vor dem Betreiber mit Eigentümer- oder Serverzugang. Dafür bleiben
    Zeitstempel, notierte Prüfwerte und Sicherungen an einem zweiten Ort.

## PDFs lesen { #pdfs-lesen }

Fremde PDFs sind der größte Angriffsweg auf ein Archiv. Belegt liest sie nie im Prozess von Server oder Worker, sondern
mit `@speicherstadt/pdf` in einem **Arbeitsprozess**: MuPDF als WebAssembly, ohne weiteres Programm im Image.

- **Umgebung:** Der Prozess sieht nur `PATH`, also weder die Datenbankadresse noch einen Schlüssel.
- **Linux:** Server, Worker und SMTP-Journal sperren beim Start ihre Umgebung und ihren Speicher für andere Prozesse desselben Benutzers; sonst warnt das Log.
- **Browser:** bekommt Seitenbilder und Text, nie das PDF ([Vorschau](dokument.md#vorschau)).
- **Image:** Der Prozess braucht `bun` und `/bin/sh`; beides ist dabei.

### Grenzen je Auftrag

Zwei Arten, damit die Vorschau nicht hinter Scans wartet. Jeder startet mit dem ersten PDF und endet nach einer Minute
ohne Arbeit. Hintergrund heißt: Volltext, Vorschaubilder, Texterkennung, Trennblätter und Teilen beim Hochladen.

| | Vorschau | Hintergrund |
| --- | --- | --- |
| Zeit je Auftrag | 20 Sekunden | 2 Minuten |
| Arbeitsspeicher | 512 MiB | 1,5 GiB |
| Größe des PDFs | 64 MiB | 128 MiB |
| Seitenbild | 16 Millionen Bildpunkte | 50 Millionen Bildpunkte |

Plane etwa 3 GiB für große Scans ein, gut 5 GiB, wenn auch Stapel über die Schnittstelle geteilt werden
(`POST /api/dokumente?trennen=1`); dann laufen bis zu drei Prozesse.

??? note "Was passiert, wenn ein PDF die Grenze reißt"
    - **Neustart:** Der Prozess wird beendet, das nächste PDF bekommt einen neuen.
    - **Vorschau** nennt den Grund; dieselbe Seite versucht sie zehn Minuten nicht wieder, nach drei solchen Seiten das ganze PDF nicht.
    - **Worker** hält den Grund am Dokument fest und versucht es nicht wieder; alles andere läuft weiter.
    - **Fairness:** Die Seiten einer Person rastert die Vorschau nacheinander.
    - **Speicher** misst Belegt alle 100 ms; ein Prozess kann die Grenze kurz überschreiten (gemessen bis zum Anderthalbfachen).

## Andere Prozesse für fremde Dateien { #kindprozesse }

Office-Dateien, PST und OST, Bilder, eingebettete E-Rechnungen, Tesseract, durchsuchbares PDF, Seiten bearbeiten und
Teilen an Trennblättern laufen ebenfalls in eigenen Prozessen, je Auftrag einer.

- **Umgebung:** nur `PATH` und, falls gesetzt, `OCR_SPRACHEN`, `TESSDATA_PREFIX`, `OMP_THREAD_LIMIT`. Eine `.env` im App-Ordner lesen sie nicht.
- **Speicher:** höchstens 3 GiB (nicht einstellbar), gemessen alle 100 ms, sonst wird er beendet.
- **Üblich:** 50 bis 200 MiB; Bild mit 50 Millionen Bildpunkten knapp 1 GiB, mit 200 Millionen gut 2 GiB; PST mit 100 MB rund 700 MiB.
- **Fehler:** In Log und am Dokument steht nur, woran er scheiterte, nicht die Fehlerausgabe (sie kann Inhalt zitieren).
