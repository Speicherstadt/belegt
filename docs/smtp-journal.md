---
title: "Mails per SMTP-Journal ins Archiv leiten"
description: >-
  Der Mailserver schickt jede Mail zusätzlich an Belegt: Einrichtung mit API-Token, Blindkopien im Umschlag und Journalberichte von Exchange.
---

# SMTP-Journal { #smtp-journal }

Statt Postfächer abzurufen, schickt der Mailserver jede Mail zusätzlich per SMTP an Belegt (Journal, etwa als Kopie an
eine eigene Adresse mit Weiterleitung). Belegt archiviert sie unverändert.

## Einrichten

1. **Nur bei Exchange, vor dem Start:** `SMTP_JOURNALBERICHTE=exchange` in `.env` setzen, sonst sind BCC-Empfänger für jeden sichtbar, der die Mail sieht ([Journalberichte](#journalberichte)). Läuft der Dienst schon, danach neu starten.
2. **Dienst starten:** eigener Prozess (`bun server/smtp.ts`, in Compose mit `--profile journal`) auf `SMTP_PORT` (2525).
3. **Token anlegen:** ein [API-Token](schnittstelle.md) mit dem Recht schreiben.
4. **Mailserver einstellen:** AUTH mit beliebigem Benutzernamen und dem Token als Passwort.
5. **Empfänger begrenzen** mit `SMTP_EMPFAENGER` (mit Komma getrennt), wenn du möchtest.
6. **STARTTLS** mit `SMTP_TLS_KEY` und `SMTP_TLS_CERT` einschalten ([Volume einhängen](netz.md#eigene-volumes)).

!!! warning "Ohne TLS geht die Anmeldung im Klartext"
    Das nur in einem eigenen, geschützten Netz.

- **Protokoll:** Dort steht `token:<Name>`; ein widerrufenes Token wird abgelehnt.
- **Doppelt:** Eine archivierte Mail nimmt Belegt an, ohne sie zweimal abzulegen.
- **Ausfall:** Sind Datenbank, Speicher oder Arbeitsspeicher nicht verfügbar, antwortet Belegt mit 451; der Mailserver versucht es später.
- **Startet der Container immer neu,** steht der Grund in `docker compose logs smtp`.

## Umschlag und Zustellungen { #umschlag }

Blindkopien (BCC) stehen meist nicht in den Kopfzeilen, nur im SMTP-Umschlag. Darum speichert Belegt zu jeder
Zustellung Absender und Empfänger des Umschlags mit Zeitpunkt, versiegelt wie die Mail.

- **Zweite Zustellung:** Kommt die Mail mit anderem Umschlag, bekommt das Dokument eine weitere; mit gleichem passiert nichts.
- **Bestätigung:** Belegt nimmt eine Mail erst an, wenn auch die Zustellung gespeichert ist.
- **Sichtbar:** auf der Seite der Mail und im [Z3-Export](pruefung.md), nur für Inhaber, Steuerberatung und Prüfer.
- **Suche:** Nur sie finden Umschlag-Empfänger mit dem Filter „An“ oder `an:` ([Mails suchen](suche.md#mails)). Ohne Kürzel findet sie niemand.

### Damit BCC ankommt

- **Feste Archivadresse:** Leitet dein Server an eine Adresse weiter, steht nur diese im Umschlag. Für BCC muss er die ursprünglichen Empfänger in den Umschlag schreiben.
- **`SMTP_EMPFAENGER`** muss dann alle diese Empfänger enthalten oder leer sein; was fehlt, lehnt Belegt ab.
- **Zeile `Bcc:` im Original:** Mitarbeiter und Tokens bekommen diese Datei nicht, außer der Mitarbeiter ist der Absender ([Blindkopien](mitarbeiter-mails.md#blindkopien)).
- **Ohne Zustellung:** Mails aus Postfächern, Importen und von früher; nachträglich lässt sie sich nicht ermitteln.
- **Nach der Löschung** einer Mail bleiben die Zustellungen wie ihr Kopf erhalten.

## Journalberichte von Exchange { #journalberichte }

Exchange schickt keine Kopie der Mail, sondern einen Bericht: Im Text stehen Absender und alle Empfänger, auch BCC und
Verteilermitglieder; die Mail hängt unverändert daran
([Microsoft](https://learn.microsoft.com/en-us/exchange/security-and-compliance/journaling/journaling),
[MS-XJRNL](https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-xjrnl/1972c2c4-edcc-467c-a3ee-199ff0a2342d)).

Mit `SMTP_JOURNALBERICHTE=exchange` packt Belegt ihn aus.

!!! warning "Nur einschalten, wenn das Journal ausschließlich von Exchange kommt"
    Die Kopfzeile `X-MS-Journal-Report` kann jeder in eine Mail schreiben. Von Exchange kommt so eine Mail wieder in
    einem Bericht an, und Belegt packt nur den äußeren aus. Ein anderer Server reicht sie unverpackt weiter: Ein Fremder
    könnte Absender und Empfänger erfinden.

!!! warning "Setz den Schalter vor der ersten Mail"
    Ohne ihn archiviert Belegt Berichte wie gewöhnliche Mails und schreibt einen Hinweis ins Log. **Ihr Text mit allen
    Empfängern ist dann für jeden sichtbar, der die Mail sieht**, und die Suche findet ihn.

!!! warning "Nur Exchange darf an die Journaladresse schreiben"
    Ein Mailserver dazwischen darf dort nur Mails deines Exchange annehmen. Sonst kann jemand einen erfundenen Bericht
    einliefern, und Belegt kann ihn nicht von einem echten unterscheiden.

    Halte die Adresse geheim und gib das API-Token nur diesem Server.

### Was beim Auspacken passiert

- **Original** bleibt der Bericht, Byte für Byte. Absender, Empfänger, Cc, Betreff, Text, Anhänge und Unterhaltung kommen aus der enthaltenen Mail; danach suchst du.
- **Zustellung** „laut Journalbericht“ neben der aus dem Umschlag, gleich sichtbar. Von aufgelösten Verteilern speichert Belegt die Mitglieder; ihre Adresse steht im Original.
- **Download:** Mitarbeiter und Tokens bekommen statt des Berichts die enthaltene Mail.
- **Nach außen:** [Links](teilen.md), [Öffnen mit](schnittstelle.md#öffnen-mit-einer-anderen-app) und die Aktion [senden](workflows.md#original-an-adresse-senden) geben keinen Bericht heraus.
- **[Löschung](fristen.md):** Weder Bericht noch Mail oder Text gibt es danach; Kopf und Zustellungen bleiben als Nachweis.
- **Aufgeteilte Zustellung:** Jeder Bericht ist ein eigenes Dokument in derselben Unterhaltung.

!!! warning "Journalpostfach nicht als Postfach abrufen"
    Sehen Mitarbeiter Mails, rufe es nicht ab. Ein Bericht, der über ein Postfach (IMAP, Microsoft 365) oder einen Import
    kommt, wird nicht ausgepackt: Er bleibt eine gewöhnliche Mail mit allen Empfängern im Text.

    Das gilt auch für Berichte, die schon im Archiv liegen, selbst wenn sie mit Schalter noch einmal kommen. Im Log steht
    ein Hinweis mit der ID des Dokuments.

??? note "Fehlerhafte Berichte"
    - **Fehlerhaft** (etwas fehlt, eine Empfängerzeile ist keine Adresse, Message-ID passt nicht, Mail nicht zerlegbar): archiviert als Original ohne Text und Anhänge, mit Fehler im Log. Mitarbeiter und Tokens bekommen ihn nicht.

### Was nicht geprüft ist

- **Anmeldung:** Belegt verlangt am Journal eine [Anmeldung](#einrichten). Ob Exchange Online sich so anmelden kann, ist nicht geprüft; sonst braucht es einen Mailserver dazwischen, der unverändert weitergibt.
- **Echte Berichte:** Geprüft ist das Auspacken nur mit nach Microsofts Beschreibung nachgebauten Berichten.
