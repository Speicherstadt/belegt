---
title: "Dokumentation: alle Funktionen im Überblick"
description: >-
  Der Einstieg in die Doku von Belegt: einrichten, Mails und Dokumente erfassen, ordnen, prüfen lassen und anbinden.
---

# Dokumentation

Den Rundgang in Bildern gibt die [Startseite](index.md). Hier der Einstieg je Bereich.

## Aufsetzen und betreiben

<div class="grid cards" markdown>

- :material-server-outline:{ .lg .middle } **[Installieren](betrieb.md)**

    ---

    Zwei Dateien, Geheimnisse, HTTPS · [Zu Hause](zuhause.md) · [Gehostet](gehostet.md)

- :material-database-outline:{ .lg .middle } **[Sichern und Wiederherstellen](sicherung.md)**

    ---

    Tägliche Sicherung mit Test-Restore

- :material-update:{ .lg .middle } **[Aktualisieren](update.md)**

    ---

    Update, PostgreSQL-Version, zurück auf die vorige Version

- :material-puzzle-outline:{ .lg .middle } **[Zusatzdienste](dienste.md)**

    ---

    Eingangsordner, Office-Ansicht, E-Rechnung prüfen · [S3](s3.md)

- :material-bell-outline:{ .lg .middle } **[Benachrichtigungen](benachrichtigungen.md)**

    ---

    Mail bei Störungen und ablaufenden Fristen

- :material-lifebuoy:{ .lg .middle } **[Wenn etwas nicht klappt](stoerungen.md)**

    ---

    Häufige Probleme · [Netze](netz.md) · [Absicherung](absicherung.md)

</div>

## Erfassen und ordnen

<div class="grid cards" markdown>

- :material-email-outline:{ .lg .middle } **[Dokumente und Mails erfassen](eingang.md)**

    ---

    Hochladen · [Postfächer](postfaecher.md) · [Firmenpostfächer](firmenpostfaecher.md) · [SMTP-Journal](smtp-journal.md) · [Scannen](scannen.md)

- :material-truck-outline:{ .lg .middle } **[Umzug aus Paperless-ngx](umzug.md)**

    ---

    Dokumente mit Tags, Feldern und Notizen übernehmen

- :material-inbox-outline:{ .lg .middle } **[Eingang einordnen](einordnen.md)**

    ---

    Aufbewahrung festlegen, Regeln und Vorschläge

- :material-tag-outline:{ .lg .middle } **[Tags und Felder](ordnung.md)**

    ---

    Korrespondenten, Tags, Typen, eigene Felder · [Workflows](workflows.md)

- :material-magnify:{ .lg .middle } **[Suchen und filtern](suche.md)**

    ---

    Volltext, Mail-Kürzel, gespeicherte Ansichten, ZIP

- :material-file-document-outline:{ .lg .middle } **[Das Dokument](dokument.md)**

    ---

    Vorschau, Seiten, Notizen · [E-Rechnungen](e-rechnungen.md) · [Teilen](teilen.md)

</div>

## Fristen, Zugänge und Prüfung

<div class="grid cards" markdown>

- :material-clock-outline:{ .lg .middle } **[Fristen und Löschen](fristen.md)**

    ---

    Fristen nach § 147 AO, Sperren, Löschen mit zweiter Person

- :material-account-group-outline:{ .lg .middle } **[Zugänge](zugaenge.md)**

    ---

    Steuerberatung, Prüfer, Mitarbeiter · [Mails](mitarbeiter-mails.md)

- :material-key-outline:{ .lg .middle } **[Anmeldung absichern](anmeldung.md)**

    ---

    Zweiter Faktor, Passkey, Passwort vergessen

- :material-shield-check-outline:{ .lg .middle } **[Betriebsprüfung](pruefung.md)**

    ---

    Hash-Kette, Prüferzugang (Z1), Datenträger (Z3)

- :material-eye-outline:{ .lg .middle } **[Zugriffsprotokoll](zugriffsprotokoll.md)**

    ---

    Wer hat welches Dokument geöffnet, ab Werk aus

- :material-file-certificate-outline:{ .lg .middle } **[Verfahrensdokumentation](verfahrensdoku.md)**

    ---

    Aus dem Stand erzeugt, mit deinen Angaben · [Testat](testat.md)

</div>

## Anbinden und mitmachen

<div class="grid cards" markdown>

- :material-api:{ .lg .middle } **[Programme und Webhooks](schnittstelle.md)**

    ---

    Tokens, Webhooks, MCP

- :material-code-tags:{ .lg .middle } **[REST-API](api.md)**

    ---

    Alle Aufrufe mit Rechten und Antworten

- :material-login:{ .lg .middle } **[Anmelden über einen Anbieter](einbetten.md)**

    ---

    OpenID Connect und Einbetten

- :material-wrench-outline:{ .lg .middle } **[Entwickeln](entwicklung.md)**

    ---

    Befehle und Tests · [Architektur](architektur.md)

- :material-source-pull:{ .lg .middle } **[Mitwirken](mitwirken.md)**

    ---

    Pull Requests · [Bezeichner](bezeichner.md)

- :material-book-open-variant:{ .lg .middle } **[Glossar](glossar.md)**

    ---

    GoBD, Hash-Kette, Siegel, ASN

</div>

## Drei Arten der Aufbewahrung

| Art | Was | Wie lange |
| --- | --- | --- |
| **Pflicht** | Buchungsbelege, Geschäftsbriefe, Bücher und Abschlüsse | 8, 6 bzw. 10 Jahre (§ 147 AO), gesperrt bis Fristende |
| **Freiwillig mit Frist** | Verträge, Garantien | gesperrt bis zu einem selbst gewählten Tag |
| **Frei** | alles andere | löschbar, solange keine [Sperre](fristen.md#sperren) gilt |

Nicht Teil von Belegt: Buchhaltung (Haben), Mail lesen und schreiben (Kontext), Dokumente bearbeiten (Schreibzeug). Eine
Zertifizierung gibt es für GoBD nicht; möglich ist später ein [Testat](testat.md) nach IDW PS 880.
