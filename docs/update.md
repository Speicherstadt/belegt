---
title: "Belegt aktualisieren und zurücksetzen"
description: >-
  Update in vier Schritten mit Sicherung, PostgreSQL von 18 auf 19 umziehen, auf die vorige Version zurück und Hinweis auf neue Versionen.
---

# Aktualisieren

!!! warning "Nie ohne Sicherung"
    Migrationen lassen sich nicht zurückspielen. Zurück kommst du nur mit der Sicherung von vor dem Update.

## In vier Schritten { #aktualisieren }

1. **Sichern:** `docker compose exec backup backup.sh` ([Sicherung](sicherung.md)).
2. **PostgreSQL-Version ansehen:**

    ```bash
    docker compose exec postgres postgres --version
    ```

    Steht dort 18 (Installationen von vor 0.1.1), trag **vor** dem nächsten Schritt `POSTGRES_VERSION=18` in `.env` ein.
    `compose.yml` startet heute 19; [umziehen](#postgres-version) kannst du später.

3. **`compose.yml` neu laden.** Sie kommt nicht mit dem Image, und neue Einstellungen in `.env` wirken erst, wenn sie sie weitergibt.

    ```bash
    curl -O https://raw.githubusercontent.com/Speicherstadt/belegt/main/deploy/compose.yml
    ```

    Das überschreibt die Datei. Eigene Änderungen, etwa ein einkommentiertes Volume, gehören nach
    [`compose.override.yml`](netz.md#eigene-volumes). `.env` bleibt.

4. **Images laden und starten:**

    ```bash
    docker compose pull
    docker compose up -d
    ```

- **Profile** gibst du bei `pull` und `up` wieder an (etwa `--profile backup --profile journal`) oder trägst sie in `.env` ein (`COMPOSE_PROFILES=backup,journal`). Sonst bleiben diese Container alt.
- **Gleiche Version:** Server und Backup-Container brauchen dieselbe.
- **Version festhalten:** `BELEGT_VERSION` in `.env` (etwa `0.1.0`), sonst folgt Belegt `latest`.
- **Aus dem Quellcode gebaut** (`compose.yml` im Repository): statt Schritt 3 und 4 `git pull` und `docker compose up -d --build`.
- **Welche Version läuft,** steht unten in der Navigation und in `/api/status`.

## Wenn die Migration dauert

Die Migrationen laufen beim Start des Servers; der Worker startet erst danach. Meist ist Belegt einige Sekunden nicht
erreichbar; prüft eine Migration das ganze Archiv, etwa eine Minute bei 50.000 Dokumenten.

- **Abbruch,** etwa durch Neustart: Die Datenbank bleibt auf dem alten Stand; der nächste Start beginnt von vorn.
- **Server nach 15 Minuten ungesund:** Compose startet den Worker nicht. Sieh in `docker compose logs server` nach, warte auf „Belegt läuft“ und ruf `docker compose up -d` erneut auf.

## Neue PostgreSQL-Hauptversion { #postgres-version }

Jede Hauptversion liest nur ihr eigenes Datenverzeichnis. Liegen nur Daten einer anderen dort, startet `postgres` nicht
und nennt im Log die Zeile für `.env`. Mit `POSTGRES_VERSION=18` bleibt alles, wie es ist.

Der Umzug von 18 auf 19 geht nach dem Update, mit dem neuen `compose.yml`:

```bash
docker compose exec backup backup.sh
docker compose --profile '*' stop
docker compose run --rm --no-deps --entrypoint mv postgres /var/lib/postgresql/18 /var/lib/postgresql/alt-18
# in .env POSTGRES_VERSION=18 entfernen
docker compose run --rm restore latest
docker compose up -d   # mit den Profilen wie sonst
```

Danach ist das [Zugriffsprotokoll](zugriffsprotokoll.md) leer. `alt-18` ist die alte Datenbank; lösch sie, wenn alles
stimmt.

## Zurück auf die vorige Version { #zurueck }

1. Trag die vorige Version als `BELEGT_VERSION` in `.env` ein.
2. [Stell wieder her](sicherung.md#wiederherstellen), mit der Snapshot-ID der Sicherung von vor dem Update.

!!! danger "Was danach ins Archiv kam, ist weg"
    Eine ältere Version startet nicht auf der umgestellten Datenbank („Die Datenbank gehört zu einer neueren Version von
    Belegt“). Versionen bis 0.1.4 merken das noch nicht: Sie starten, aber ohne die neueren Regeln.

## Hinweis auf neue Versionen { #neue-version }

Auf Wunsch sagt Belegt dem Inhaber, wenn es eine neuere Version gibt. Ab Werk ist das aus; einschalten auf der
Startseite in der Karte „Betrieb“.

- **Abfrage:** einmal am Tag die öffentliche Release-Liste bei GitHub (`api.github.com`, HTTPS).
- **Daten:** nichts über Installation oder Dokumente, auch nicht die installierte Version; GitHub sieht die IP-Adresse des Servers.
- **Anzeige:** neuere stabile Version mit Link auf die Release-Hinweise. Release Candidates meldet Belegt nicht; läuft selbst einer, meldet es die fertige Version.
- **Keine Antwort:** Der letzte Stand bleibt, neuer Versuch am nächsten Tag.
- **Protokoll:** Ein- und Ausschalten steht im Audit-Log, eingeschaltet auch in der [Verfahrensdokumentation](verfahrensdoku.md).

Das Update spielst du selbst ein, nach einer [Sicherung](sicherung.md).
