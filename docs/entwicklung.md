---
title: "Belegt entwickeln: starten und testen"
description: >-
  Belegt lokal starten, testen und ändern: Befehle, Tests gegen PostgreSQL, Umgebungsvariablen, Migrationen und Veröffentlichen.
---

# Entwicklung

So startest, testest und änderst du Belegt. Grundsätze, Aufbau und Stack stehen unter [Architektur](architektur.md).

## Befehle

```sh
bun install
bun run dev:server   # Server auf Port 3000 (PORT), braucht DATABASE_URL; wendet beim Start die Migrationen an
bun run dev:app      # Oberfläche mit Vite, leitet /api an den Server
bun server/smtp.ts   # SMTP-Journal (docs/smtp-journal.md)
bun server/worker.ts # Worker: Postfächer, Eingangsordner, Webhooks, Workflows, Text und E-Rechnungen, Benachrichtigungen
bun run typecheck
bun run lint         # Biome und checks; bun run format behebt Formatfehler
bun run test         # Vitest
bun run e2e          # Playwright mit axe gegen echten Server (Port 3185) und Vite (5185), braucht E2E_DATABASE_URL
bun run build
bun run build:demo   # die Demo ohne Server nach dist-demo ([Die Demo](#die-demo))
```

### Regeln von `bun run lint`

Er prüft mit [`checks`](https://github.com/firsttris/workflows#checks) auch:

- keine Datei über 400 Zeilen,
- kein Text der Oberfläche im Code,
- kein Kreis von Importen zwischen den Ordnern in `server/` und `src/`,
- kein neues `let` außerhalb der Tests.

Was schon vorher so war, steht in `.checks/` und darf nur weniger werden (`checks file-size --clean`, `checks i18n
--clean`, `checks let --clean`). Lange Funktionen zeigt Biome als Hinweis; die neuen nennt im Pull Request der Workflow
„PR-Regeln“ ([Mitwirken](mitwirken.md#automatische-pruefungen)).

### Oberfläche

Die installierbare App (Manifest, Service Worker, Seite ohne Verbindung) steht in `src/pwa/`; Vite liefert sie in der
Entwicklung aus und legt sie beim Bauen nach `dist`. Die Symbole in `public/icons/` erzeugt `bun scripts/symbole.ts` aus
`docs/assets/icon.svg` und `icon-maskable.svg`.

Texte der Oberfläche stehen in `messages/de.json` und `messages/en.json` (Paraglide); `bun install` und
`bun run typecheck` übersetzen sie nach `src/paraglide/`. Die Sprache folgt dem Browser, sonst Deutsch.

## Antworttypen der Schnittstelle

Was die Schnittstelle antwortet, steht einmal in `shared/api/`, nach Bereich in einer Datei. Eine Tabellenzeile ist
`typeof tabelle.$inferSelect` aus `server/db/`, eine zusammengesetzte Antwort meist ein Interface (manchmal eine
Schnittmenge mit `&`). Geheime Spalten wie `tokenHash` oder `ciphertext` lässt der Typ mit `Omit` weg.

Der Server baut seine Antworten mit diesen Typen (bei Bedarf `satisfies`), `src/lib/api-*.ts` macht daraus mit
`Serialized<T>` die Form nach JSON (`Date` wird zum String). Ändert sich eine Spalte, meldet `bun run typecheck` die
Stellen in der Oberfläche. `shared/` holt aus `server/db/` nur Typen (`import type`), damit nichts von Drizzle oder
Postgres ins Bundle kommt.

Die Query-Keys der Oberfläche kommen aus `src/lib/keys.ts`, je Bereich.

## Tests

Was GoBD betrifft (Sperren, Kette, Löschlauf), wird immer gegen Postgres getestet, nie nur mit Mocks. Ein Fehler beginnt
mit einem roten Test. Vor jedem Merge prüft ein eigener Agent unabhängig.

Vitest für alles ohne Browser, Playwright für das, was jemand klickt. Tests gegen Postgres brauchen `TEST_DATABASE_URL`
und werden sonst übersprungen; die CI setzt sie immer. Die Tests der Texterkennung brauchen `tesseract` (mit Deutsch),
etwa `apt install tesseract-ocr-deu`; sonst werden sie übersprungen.

PDFs liest in den Tests wie im Betrieb `@speicherstadt/pdf` (`server/pdf/reader.ts`), dafür braucht es kein weiteres
Programm. Den Test mit dem echten KoSIT-Validator startet `VALIDATOR_TEST_URL` (etwa `docker build -t belegt-validator
-f deploy/validator/Containerfile deploy/validator`, `docker run -p 8081:8080 belegt-validator`, dann
`http://localhost:8081`), den mit Gotenberg `VORSCHAU_TEST_URL`; die CI setzt beide.

```sh
TEST_DATABASE_URL=postgres://belegt:belegt@localhost:5432/belegt_test bun run test
```

Die Tests der Sicherung (`deploy/backup/skripte.test.ts`) prüfen Belegts Skripte für das gemeinsame Backup-Image
(`ablegen`, `pruefen`, `einspielen`, `melden`) und brauchen `pg_dump` und `pg_restore` in der Version der
Testdatenbank, dazu `psql`, `sha256sum` und `jq`. Das Image selbst (restic, Zeitplan, Statusdatei) testet
Speicherstadt/bausteine; das echte restic läuft in der CI im Job „Container bauen und starten“.

Die E2E-Tests starten einen eigenen Server mit frischer Datenbank unter `E2E_DATABASE_URL` (Vorgabe
`postgres://belegt:belegt@localhost:5432/belegt_e2e`; sie wird gelöscht und neu angelegt) und richten Belegt zuerst über
die Oberfläche ein (`e2e/einrichten.setup.ts`). Für die Testmail läuft daneben ein nachgebauter SMTP-Server auf Port
3187 (`E2E_SMTP_PORT`), dazu das SMTP-Journal auf Port 3188 (`E2E_JOURNAL_PORT`).

Der Server läuft dabei wie im Betrieb als eigene App-Rolle `<name>_app`; der Benutzer aus `E2E_DATABASE_URL` migriert
und braucht dafür `CREATEROLE`.

Jeder Test läuft am Desktop und am Handy (Projekte `desktop` und `handy`). In der CI laufen beide je in zwei Teilen
nebeneinander, jeder Teil mit eigener Datenbank. Ein Test darf sich darum nicht auf Daten aus einer anderen Datei
verlassen. Einen Teil wie in der CI startet:

```sh
bun run e2e --project=desktop --shard=1/2
```

Daneben legt der Lauf `<name>_vorlage` an (einmal migriert) und je Vitest-Worker `<name>_<Nummer>` als Kopie davon
(`server/test-db.ts`). Der Benutzer braucht `CREATEDB`; Tests, die eine Manipulation an den Triggern vorbei
nachstellen, brauchen einen Superuser.

`TEST_DATABASE_URL` nie auf einen Server mit echten Daten zeigen lassen: Die Tests legen Datenbanken daneben an und
löschen sie wieder.

## Einstellungen

| Variable | Bedeutung | Vorgabe |
| --- | --- | --- |
| `PORT` | Port des Servers | `3000` |
| `DATABASE_URL` | Postgres; Pflicht für Server, Worker und SMTP-Journal. Mit getrennten Rollen die App-Anmeldung (docs/absicherung.md) | – |
| `MIGRATION_DATABASE_URL` | Eigentümer der Datenbank, nur für Migrationen und die Rechte der App-Anmeldung; `bun server/migrate.ts` oder der Server selbst | – |
| `DOCUMENTS_DIR` | Wurzel des Dateispeichers | `data/dokumente` |
| `BETTER_AUTH_SECRET` | Schlüssel für Sitzungen, mindestens 32 Zeichen; Pflicht für den Server | – |
| `BETTER_AUTH_URL` | Adresse, unter der Belegt erreichbar ist | `http://localhost:3000` |
| `BELEGT_SCHLUESSEL` | Schlüssel für Passwörter von Postfächern und Geheimnisse von Webhooks, 32 Bytes base64 (`openssl rand -base64 32`); Pflicht für den Worker | – |
| `ABRUF_MINUTEN` | Abstand der Abrufe im Worker | `5` |
| `EINGANG_ORDNER` | Ordner, den der Worker überwacht (docs/eingang.md) | – |
| `EINGANG_ORDNER_TAGS` | Unterordner im Eingangsordner als Tags (`true` oder `false`, docs/eingang.md) | `false` |
| `IMPORT_ORDNER`, `IMPORT_MAX_GB` | Ordner für hochgeladene Exporte aus Paperless-ngx, den Server und Worker teilen, und ihre größte Größe in GB (docs/umzug.md) | `data/import`, `20` |
| `TRENNBLATT_CODE` | Inhalt des Codes auf Trennblättern, an denen gescannte Stapel geteilt werden | `BELEGT-TRENNER` |
| `OCR_SPRACHEN` | Sprachen für die Texterkennung (Tesseract), etwa `deu+eng+fra` | `deu+eng` |
| `ARCHIVFASSUNG` | Durchsuchbares PDF für Scans, wenn Tesseract da ist (`true` oder `false`, docs/dokument.md) | `true` |
| `SMTP_PORT`, `SMTP_EMPFAENGER`, `SMTP_TLS_KEY`, `SMTP_TLS_CERT` | SMTP-Journal: Port, erlaubte Empfänger, Pfade zu Schlüssel und Zertifikat für STARTTLS | `2525`, alle, ohne TLS |
| `SMTP_JOURNALBERICHTE` | `exchange`: Journalberichte von Exchange auspacken (docs/smtp-journal.md#journalberichte) | aus |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Apps für IMAP mit OAuth (docs/postfaecher.md) | – (Mandant `common`) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME` | Anmelden über einen OpenID-Connect-Anbieter (docs/einbetten.md) | –, Name `Firmenkonto` |
| `BELEGT_EMBED_ORIGIN` | Die eine Seite, die Belegt in einem Frame zeigen darf | – |
| `S3_ENDPUNKT`, `S3_BUCKET`, `S3_REGION`, `S3_ZUGANG_ID`, `S3_ZUGANG_GEHEIMNIS`, `S3_PFAD_STIL`, `S3_SPERRE_TAGE` | Dateien in S3 mit Object Lock statt `DOCUMENTS_DIR` (docs/s3.md) | –, `us-east-1`, `true`, `0` |
| `S3_SCHLUESSEL`, `S3_PFAD_HMAC` | Optionale clientseitige Verschlüsselung der S3-Originale (32 Bytes base64, mit Komma für Rotation) und HMAC-Objektnamen (docs/s3.md) | –, `false` |
| `TSA_URL` | Zeitstempeldienst nach RFC 3161 für den täglichen Zeitstempel über die Kette (docs/pruefung.md) | – |
| `KI_URL`, `KI_MODELL` | Sprachmodell (Ollama) für Vorschläge zur Einordnung, auf eigenem Server (docs/einordnen.md) | – |
| `OEFFNEN_MIT_NAME`, `OEFFNEN_MIT_URL` | Knopf „Öffnen mit …“ für eine andere App, Adresse mit `{url}` und `{name}` (docs/schnittstelle.md) | – |
| `MAIL_SMTP_URL`, `MAIL_SMTP_PASSWORT`, `MAIL_ABSENDER` | Benachrichtigungen per Mail: SMTP-Server (`smtp://benutzer@host:587` mit STARTTLS, `smtps://…:465`), Passwort, Absender (docs/benachrichtigungen.md) | –, –, `belegt@<Host von BETTER_AUTH_URL>` |
| `VORSCHAU_URL` | Vorschau-Dienst mit der Schnittstelle von Gotenberg für die Ansicht von Office-Dateien (docs/dienste.md) | – |
| `VALIDATOR_URL` | KoSIT-Validator als Dienst für die Prüfung von E-Rechnungen (docs/dienste.md) | – |

## Migrationen

Die erste Migration (`drizzle/0000_gobd_kern.sql`) ist die SQL-Vorlage aus `@speicherstadt/gobd-kern` mit dem Präfix
`belegt`: Audit-Log als Hash-Kette, Siegel, Sperren und die Prüfung. Seit `drizzle/0060_siegel_dokumente.sql`
(`umstellungSql` aus dem Kern 0.5) gehen Siegel über ein Dokument mit Formatversion statt über die Zeile.

Tabellen stehen in `server/db/schema.ts`; `bun --bun drizzle-kit generate --name <name>` erzeugt die Migration,
versiegelte und protokollierte Tabellen meldet sie danach mit `SELECT belegt_seal_table('…')` oder `SELECT
belegt_audit_table('…')` an. Eine Migration an einer versiegelten Tabelle steht zwischen `SELECT
belegt_migration_begin()` und `SELECT belegt_migration_check()`; ändert sie, was ins Dokument gehört, meldet sie mit
`SELECT belegt_seal_format('…')` ein neues Format an.

Die Regeln stehen in der README des Kerns, [„Schema einer versiegelten Tabelle
ändern“](https://github.com/Speicherstadt/bausteine/blob/main/packages/gobd-kern/README.md#schema-einer-versiegelten-tabelle-ändern).
Rechte vergibt keine Migration: Nach jedem Lauf leitet `server/db/permissions.ts` sie aus den Triggern ab
(`belegt_append_only` nimmt UPDATE und DELETE); `server/db/permissions.test.ts` versucht als App-Rolle, was verboten
ist. Eine Migration, die schon auf `main` ist, wird nie mehr geändert.

Der Kern kommt als Datei vom Release in `Speicherstadt/bausteine` (`package.json`); eine neue Version trägt man dort mit der neuen URL ein. Ändert
sie das SQL der Vorlage, übernimmt eine neue Migration die geänderte Funktion mit `CREATE OR REPLACE`, erzeugt aus
dem Paket (so `0057_siegel_aus_der_kette.sql` für die Prüfung aus 0.2.1, die fehlende Siegel aus der Kette meldet).

## Veröffentlichen

Eine neue Version startet der Knopf **Actions → Bump version → Run workflow** auf `main` (`patch`, `minor`, `major`;
`preminor` für einen Release Candidate).

Er erhöht die Version in `package.json`, taggt `vX.Y.Z` und startet `release.yml`: CI (übersprungen, wenn `main`
denselben Code schon geprüft hat), dann das Image für amd64 und arm64 nach Docker Hub (`tristanteu/belegt`, Tags
`x.y.z`, `x.y`, `latest`) und GHCR, die Beschreibung auf Docker Hub aus dem README und das GitHub-Release.

Ein Release Candidate bekommt `x.y.z-rc.N` und `next`, ein Start von Hand auf `main` das Tag `edge`. Die Workflows
kommen aus [firsttris/workflows](https://github.com/firsttris/workflows).

Einmalig im Repository einzurichten:

- Secret `DOCKER_PAT`: Zugangstoken von Docker Hub für `tristanteu` (Account Settings → Personal access tokens, Recht
  Read & Write).
- Settings → Pages → Source „GitHub Actions“ für die Doku, von Hand; danach veröffentlicht `docs.yml` sie bei jeder
  Änderung an `docs/` (den ersten Lauf unter Actions → Docs → Re-run starten).
- Die GitHub-App [Renovate](https://github.com/apps/renovate) für dieses Repository (`.github/renovate.json5`).
  Postgres und Gotenberg hebt sie in Compose, Containerfiles und CI nur gemeinsam an, je in einem eigenen Pull Request.

## Website der Doku

`docs/` erscheint als [belegt.store](https://belegt.store/), gebaut mit [Astro Starlight](https://starlight.astro.build/)
aus `website/` und dem Paket [`@speicherstadt/docs`](https://github.com/Speicherstadt/bausteine/tree/main/packages/docs).
`.github/workflows/docs.yml` prüft sie in Pull Requests und veröffentlicht sie von `main`, mit der Demo unter `/demo/`.

```sh
cd website
bun install --frozen-lockfile
bun run dev         # Vorschau beim Schreiben
bun run build && bun run typecheck && bun run check:dist
```

Eine neue Seite in `docs/` braucht eine `description:` im Front Matter und ihren Eintrag in `website/src/nav.ts`.

## Bilder für README und Doku

```sh
E2E_DATABASE_URL=postgres://belegt:belegt@localhost:5432/belegt_bilder bun run docs:screenshots
```

`e2e/screenshots.ts` startet Belegt wie die E2E-Tests mit frischer Datenbank (sie wird gelöscht und neu angelegt), aber
auf eigenen Ports (App 5195, Server 3195), legt erfundene Firmen, Dokumente, Mails und Workflows an und nimmt jede Seite
hell und dunkel auf.

Die Bilder liegen als `docs/assets/screenshot-<name>.png` und `-dunkel.png` vor, 1440 × 900 ohne Rahmen im Bild. Kante
und Schatten setzt die Doku per CSS; Webseiten mit eigenem CSS (speicherstadt.org, teufel-it.de) nehmen die Bilder, wie
sie sind.

Danach rendert `bun run docs:social-preview` das Vorschaubild für Links (`docs/social-preview.png`, 1280 × 640) aus
`scripts/social-preview/`. Jedes Bild vor dem Commit ansehen.

In der CI läuft das nach jedem erfolgreichen Release von selbst, wenn sich seit den letzten Bildern etwas an App,
Server, Texten oder Testdaten geändert hat; zwischendurch per Knopf: **Actions → Screenshots erneuern → Run workflow**
nimmt die Bilder im Playwright-Image auf und committet die geänderten auf den Branch, auf dem der Lauf startet.

Danach baut er die Dokumentation neu und veröffentlicht sie, denn sein Commit startet als Commit des Workflows kein `on:
push`.

## Die Demo

Die [Demo](https://belegt.store/demo/) ist dieselbe App ohne Server, auf GitHub Pages unter `/demo/`. Im Vite-Modus
`demo` (`bun run build:demo`, zum Ausprobieren `bunx vite --mode demo`) importiert `src/main.tsx` vor dem Start
`src/demo/einbauen.ts`: Es lenkt die Anfragen der App an `/api` auf einen Server in der Seite (`src/demo/antworten.ts`)
und die Bilder, Vorschauen und Downloads auf aufgenommene Dateien (`src/lib/adresse.ts`).

Oben steht ein Hinweis, dass die Demo Testdaten zeigt; was schreibt, beantwortet sie mit „In der Demo nicht möglich“.

Die Antworten sind echt: `e2e/demo-aufnahme.ts` nimmt sie am Ende von „Screenshots erneuern“ mit denselben erfundenen
Daten auf (`demo/aufnahme.json`, Dateien in `demo/dateien/`). Dabei besucht es jede Seite, jeden Reiter und jedes
Dokument; die Liste der Dokumente holt es je Gruppe ganz, Suche, Filter, Sortierung und Seiten rechnet die Demo selbst.

Von der Vorschau eines PDFs nimmt es die ersten 20 Seiten auf, jede als ein Bild mit 900 Pixeln Breite und ihrem Text.
Was die Aufnahme nicht kennt, ist in der Demo 404. Nach einer Änderung an der Oberfläche deshalb „Screenshots erneuern“
starten, dann passen Bilder und Demo wieder zusammen.

Die Docs bauen die Demo bei jeder Änderung an der App neu.

Die Sicherungen der GoBD (Sperren, Hash-Kette, Siegel) liegen in Postgres und laufen in der Demo nicht; sie zeigt nur,
wie die App ihr Ergebnis anzeigt. `e2e/demo.spec.ts` prüft die Demo mit dem Vite-Server im Modus `demo`,
`src/demo/aufnahme.test.ts`, ob die Aufnahme zu jedem PDF Bild und Text jeder Seite hat; scheitert er, die Demo neu aufnehmen.
