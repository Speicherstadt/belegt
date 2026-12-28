---
title: "Belegt mit Docker Compose installieren"
description: >-
  Belegt auf dem eigenen Server starten: zwei Dateien holen, Geheimnisse erzeugen, HTTPS mit Caddy und die Zusatzdienste einschalten.
---

# Belegt installieren

In wenigen Schritten läuft Belegt auf deinem Server. Du brauchst Docker oder Podman.

Keinen eigenen Server oder keine IT? Belegt gibt es auf Anfrage [gehostet oder über einen IT-Dienstleister](gehostet.md).

**Häufig gesucht:** [Geheimnisse](#geheimnisse) · [HTTPS](#https) · [Sichern](sicherung.md) · [Aktualisieren](update.md) · [Störungen](stoerungen.md)

## Starten

Das Image `tristanteu/belegt` (auch `ghcr.io/speicherstadt/belegt`, für amd64 und arm64) liegt auf Docker Hub und GHCR.

1. Hol die zwei Dateien. Den Quellcode brauchst du nicht.

    ```bash
    mkdir belegt && cd belegt
    curl -O https://raw.githubusercontent.com/Speicherstadt/belegt/main/deploy/compose.yml
    curl -o .env https://raw.githubusercontent.com/Speicherstadt/belegt/main/deploy/compose.env.example
    chmod 600 .env
    ```

2. Öffne `.env` (etwa mit `nano .env`) und trag die [Geheimnisse](#geheimnisse) ein, mindestens die ersten vier.
3. Setz `BELEGT_URL` auf die Adresse, unter der Belegt erreichbar ist (hinter einem Proxy die öffentliche mit HTTPS).
4. Starte:

    ```bash
    docker compose up -d
    ```

5. Lies den Einrichtungscode aus `docker compose logs server`. Er gilt bis zum nächsten Neustart.
6. Öffne `BELEGT_URL` und leg mit dem Code das erste Konto an, den Inhaber.

## Geheimnisse erzeugen { #geheimnisse }

Jeden Wert einzeln erzeugen. Die ersten vier braucht jede Installation.

| Schlüssel | Format und Befehl | Wofür |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Buchstaben und Ziffern: `openssl rand -hex 24` | Eigentümer `belegt` der Datenbank (Migrationen, `MIGRATION_DATABASE_URL`) |
| `APP_DB_PASSWORD` | Buchstaben und Ziffern: `openssl rand -hex 24` | [App-Rolle](absicherung.md#getrennte-datenbankrollen) `belegt_app` (`DATABASE_URL`) |
| `BETTER_AUTH_SECRET` | mindestens 32 Zeichen: `openssl rand -hex 32` | Sitzungen; verschlüsselt TOTP-Geheimnisse und Backup-Codes |
| `BELEGT_SCHLUESSEL` | 32 Bytes base64 (44 Zeichen): `openssl rand -base64 32` | verschlüsselt Zugangsdaten in der Datenbank (siehe unten) |
| `S3_SCHLUESSEL` | 32 Bytes base64, anderer als oben; mehrere mit Komma | Originale im [S3-Bucket](s3.md) |
| `RESTIC_PASSWORD` | beliebig: `openssl rand -base64 32` | [Sicherung](sicherung.md) mit restic |
| `FTP_PASSWORT` | mindestens 8 Zeichen: `openssl rand -hex 12` | FTP für [Netzwerkscanner](scannen.md) |

`BELEGT_SCHLUESSEL` verschlüsselt Passwörter und Refresh-Tokens der Postfächer, das Geheimnis des Firmenzugangs,
Paperless-Tokens, Webhook-Geheimnisse und Kopfzeilen von Workflows.

!!! warning "Zweiter Ort"
    Was zusätzlich an einen zweiten Ort gehört, steht unter [Sichern](sicherung.md).

Die übrigen Geheimnisse in `compose.env.example` (`*_CLIENT_SECRET`, `S3_ZUGANG_GEHEIMNIS`, `MAIL_SMTP_PASSWORT`,
`AWS_SECRET_ACCESS_KEY`) vergibt der jeweilige Anbieter.

## HTTPS mit Caddy { #https }

Mit dem Profil `https` stellt [Caddy](https://caddyserver.com) Belegt unter einer Domain mit automatischem Zertifikat
bereit.

1. Die Domain zeigt auf den Server, die Ports 80 und 443 sind offen.
2. Setz in `.env` `DOMAIN`, `BELEGT_URL=https://<DOMAIN>` und `BELEGT_PORT=127.0.0.1:3000` (Server nur lokal erreichbar).
3. Starte:

    ```bash
    docker compose --profile https up -d
    ```

!!! warning "HSTS gilt auch für Subdomains"
    Caddy setzt HSTS mit `includeSubDomains`: Browser öffnen ein Jahr lang jede Subdomain nur über HTTPS. Läuft eine noch
    ohne, nimm `includeSubDomains` heraus. Ohne `DOMAIN` (`localhost`) setzt Caddy kein HSTS, sonst gälte es für alle Ports.

### Eigener Proxy, Uploads und Anmeldelimit

- **Vorlage:** `deploy/Caddyfile` für einen eigenen Caddy, mit demselben Block. Rahmen und Inhaltstyp setzt Belegt selbst.
- **Uploads:** Caddy setzt keine Grenze, weil der Export aus Paperless-ngx bis `IMPORT_MAX_GB` groß sein darf.
- **SMTP-Journal** geht nicht über Caddy; für STARTTLS siehe [SMTP-Journal](smtp-journal.md#einrichten).
- **Anmeldeversuche** begrenzt Belegt je Client-Adresse aus der Verbindung.
- **`X-Forwarded-For`** gilt nur von Proxys aus `BELEGT_TRUSTED_PROXIES` (Adressen oder Netze, mit Komma); dann zählt der rechteste Eintrag, der selbst kein solcher Proxy ist.
- **Compose** setzt dafür die feste Adresse von Caddy im Netz `proxy`. Für einen eigenen Proxy trägst du seine Adresse ein; ohne Eintrag teilen sich alle einen Zähler.

Belegt zu Hause, Caddy auf einem VPS und ein Tunnel dazwischen: [Zu Hause betreiben](zuhause.md).

## Was du als Nächstes einschaltest

| Aufgabe | Seite |
| --- | --- |
| Sicherung mit Test-Restore | [Sichern und Wiederherstellen](sicherung.md#sichern) |
| Mails bei Störungen | [Benachrichtigungen](benachrichtigungen.md) |
| Eingangsordner, Office-Ansicht, E-Rechnungen prüfen, Paperless | [Zusatzdienste](dienste.md) |
| Originale in S3 | [S3 mit Object Lock](s3.md) |
| Härtung | [Absicherung](absicherung.md) |
| Updates | [Aktualisieren](update.md) |

Belegt läuft als ein Image für Server und Worker neben PostgreSQL. Der Server wendet beim Start die Migrationen an und
liefert die Oberfläche aus. Der Worker ruft Postfächer ab, überwacht den Eingangsordner, stellt Webhooks zu, führt
Workflows aus und liest Text, auch aus Scans.

## Neue PostgreSQL-Hauptversion { #postgres-version }

Startet PostgreSQL nach einem Update nicht: [Neue PostgreSQL-Hauptversion](update.md#postgres-version).

## E-Rechnungen prüfen { #erechnung-pruefen }

Die Prüfung schaltest du unter [Zusatzdienste](dienste.md#erechnung-pruefen) ein.

## Sichern, Rollen und Updates { #sichern }

Die Schritte stehen auf eigenen Seiten: [Sichern](sicherung.md#sichern), [Datenbankrollen](absicherung.md#getrennte-datenbankrollen)
und [Aktualisieren](update.md#aktualisieren).

<span id="getrennte-datenbankrollen"></span><span id="aktualisieren"></span>
