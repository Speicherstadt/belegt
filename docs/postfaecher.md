---
title: "Mails aus Postfächern archivieren"
description: >-
  Ein Postfach per IMAP, JMAP, Microsoft 365 oder Google anbinden: Belegt holt neue Mails nur lesend ab, legt sie ab und meldet, was fehlt.
---

# Postfächer anbinden

!!! note "Microsoft 365 oder Google?"
    Richte zuerst [die App ein](#microsoft-365-und-google). Ohne sie fehlt die Anmeldung mit deinem Konto.

Belegt holt Mails aus einem Postfach ab und archiviert sie. Für eine ganze Firma gibt es
[Firmenpostfächer](firmenpostfaecher.md), für jede Mail direkt vom Server das [SMTP-Journal](smtp-journal.md).

## Postfach hinzufügen

Unter **Quellen › Postfächer › Postfach hinzufügen** wählst du:

- **Google oder Microsoft 365:** mit deinem Konto ([App einmal registrieren](#microsoft-365-und-google)). INBOX ist vorgewählt, mit „Ändern“ wählst du den Ordner.
- **Zugangsdaten:** Name, Server, Benutzer, Passwort, Ordner. Art, Port und TLS stehen unter „Erweitert“.

Belegt prüft zuerst die Verbindung (anmelden, Ordner öffnen, Ordnerliste; bei JMAP Sitzung und Ordner) und bricht nach
15 Sekunden ab. Schlägt sie fehl, speichert es nichts und nennt den Grund; deine Eingaben bleiben. Steht sie, startet der
erste Abruf von selbst.

Anlegen darf nur der Inhaber: Die Prüfung verbindet sich mit jedem Host, den der Server erreicht.

## So läuft der Abruf

Der Worker (`bun server/worker.ts`, eigener Prozess) holt alle `ABRUF_MINUTEN` neue Mails ab, nur lesend. Im Postfach
ändert Belegt nur, was du als [Aktion nach dem Abholen](mail-aktionen.md#nach-dem-abholen) einstellst.

- **Jetzt abrufen** startet sofort. Je Postfach läuft höchstens ein Abruf; läuft schon einer, sagt der Klick das.
- **Stand:** Belegt merkt sich je Postfach die letzte UID. Nummeriert der Server neu (UIDVALIDITY), beginnt es von vorn und erkennt doppelte Mails.

## Passwörter und Fehlermeldungen

Das Passwort liegt verschlüsselt in der Datenbank (AES-256-GCM, Schlüssel `BELEGT_SCHLUESSEL`) und erscheint weder in
der Oberfläche noch im Audit-Log.

- **Am Postfach:** bei erkanntem Grund ein fester Satz (etwa „Die Anmeldung beim Postfach ist fehlgeschlagen“ oder „Der Abruf ist an der Datenbank gescheitert“), sonst eine kurze Meldung ohne Serverantwort und Zugangsdaten.
- **Nur beim Anlegen** sieht der Inhaber den Text des Servers. Enthält er Passwort oder Token, auch kodiert, steht dort ein fester Satz.
- **Abgebrochene Prüfung:** Bei IMAP läuft sie bis zum Zeitlimit von imapflow weiter, bei JMAP endet sie.

## Postfach ändern oder entfernen

Name, Server, Port, TLS, Benutzer, Ordner und Passwort lassen sich ändern; ohne neues Passwort bleibt das alte.

- **Nur mit neuem Passwort:** Server, Port, Benutzer oder TLS abschalten, damit das alte nicht an einen anderen Server oder (JMAP) unverschlüsselt geht.
- **STARTTLS:** Auch ohne direktes TLS (etwa Port 143) verlangt IMAP STARTTLS und bricht ohne Verschlüsselung vor der Anmeldung ab.
- **Von vorn** beginnt der Abruf, wenn sich Server, Port, Benutzer oder Ordner ändert.
- **Aktionen:** Bei anderem Server, Port oder Benutzer entfallen vorgemerkte Aktionen (im Protokoll „entfallen“), denn ihre UIDs gehörten zum alten Postfach.
- **Microsoft und Google:** Nur Name und Ordner lassen sich ändern (mit allen Ordnern nur der Name).

**Entfernen** geht, solange keine [Aktion nach dem Abholen](mail-aktionen.md#nach-dem-abholen) vorgemerkt oder
protokolliert wurde. Danach nur **Deaktivieren**, denn dieses Protokoll ist unveränderbar. Deaktivieren wirkt sofort:
Abruf und Aktionen enden vor der nächsten Mail. Nach dem Aktivieren geht es dort weiter.

## JMAP, etwa mit Stalwart

Belegt holt die Sitzung unter `https://<Server>:<Port>/.well-known/jmap` und meldet sich mit Benutzer und Passwort an.

- **Ein Server:** Zeigt die Sitzung für API oder Download auf anderen Host oder Port, bricht der Abruf ab. So gehen Zugangsdaten nur an diesen Server.
- **Ordner:** Name oder Rolle (`INBOX` für den Posteingang).
- **Neue Mails:** Erst kommt der ganze Ordner, dann nur, was neu hinein kam oder verschoben wurde (`Email/changes`). Kennt der Server den Stand nicht mehr, holt Belegt neu.
- **Große Ordner** kommen in Abschnitten von fünf Minuten, damit andere Postfächer dazwischen drankommen. Ein stummer Server hält sie nicht auf.

## Fehlende Mails { #fehlende-mails }

Gibt ein IMAP-Server (auch Microsoft 365) oder JMAP-Server eine Mail nicht heraus oder liefert sie leer, macht Belegt
mit den übrigen weiter. Die Zahl steht am Postfach, und jeder Abruf versucht sie wieder. Ist sie im Postfach gelöscht,
zählt sie nicht mehr. Für Google Workspace gilt [das hier](firmenpostfaecher.md#firmenpostfaecher-google).

??? note "Wann am Postfach ein Fehler steht"
    - **IMAP liefert gar nichts:** Belegt fragt nach einer Mail, die der Server schon einmal herausgab. Kommt auch die nicht, steht dort ein Fehler, bis er wieder liefert; dann wird das Fehlende nachgeholt.
    - **Keine solche Mail mehr im Ordner:** Der Fehler steht nur da, wenn aus diesem Postfach noch nie etwas ankam, sonst nur die Zahl.
    - **JMAP:** wenn der Server mit Fehlern antwortet und sonst nichts ankommt.

??? note "Fälle, in denen das nicht hilft"
    - **Der Server nennt die Mail nicht:** Fehlt sie in seiner Liste, erfährt Belegt nichts von ihr.
    - **Verbindung reißt immer an derselben Mail ab:** Der Abruf bleibt dort mit einem Fehler am Postfach stehen.
    - **Nur noch kaputte Mails im Ordner:** Ist eine darunter, die Belegt bis 0.1.4 still überging, kann das Postfach auf Fehler bleiben. Verloren geht nichts.
    - **Zwei Einträge für denselben Ordner:** Hat der ältere die Mail geholt, zählt der neuere sie weiter.

!!! warning "Wenn du mit Version 0.1.4 oder älter Mails abgerufen hast"
    - **Übergangene Mails:** Belegt merkt sich fehlende Mails erst seit der Version nach 0.1.4. Was davor überging, kommt nur, wenn du das Postfach neu anbindest; Vorhandenes erkennt Belegt.
    - **JMAP:** Verschwanden beim ersten Lesen Mails aus dem Ordner, konnten andere still fehlen. Binde ein solches Postfach einmal neu an.

### Leere Mails { #leere-mails }

Leere Mails, auch nur aus Leerzeichen und Zeilenenden, nimmt Belegt auf keinem Weg auf. Beim Hochladen steht ein
Fehler, in einem Archiv (MBOX, PST) überspringt Belegt sie und nennt die Zahl, das SMTP-Journal lehnt sie ab.

!!! warning "Leere Dokumente aus Version 0.1.4 und älter"
    Damals wurde daraus ein leeres Dokument, und eine [Aktion nach dem Abholen](mail-aktionen.md#nach-dem-abholen) konnte
    das Original im Postfach löschen oder verschieben. Aktionen laufen für solche Dokumente nicht mehr. Du erkennst sie am
    Dateinamen „Mail.eml“ ohne Absender und Text. Liegt das Original noch im Postfach, binde es neu an.

## Microsoft 365 und Google { #microsoft-365-und-google }

Hier meldet sich Belegt per OAuth an statt mit einem Passwort. Dafür registrierst du einmal eine App beim Anbieter, mit
`<BELEGT_URL>/api/oauth/rueckkehr` als Weiterleitungsadresse.

| | Microsoft Entra ID | Google Cloud |
| --- | --- | --- |
| App | App-Registrierung (Web) | OAuth-Client, Typ Webanwendung |
| Rechte | delegiert `IMAP.AccessAsUser.All` (Office 365 Exchange Online), `offline_access` | Gmail-API, Bereich `https://mail.google.com/` |
| Geheimnis in `.env` | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |

- **Ein Unternehmen:** `MICROSOFT_TENANT` setzen, sonst gilt `common`.
- **Fremde Google-Konten:** Außerhalb deiner Workspace-Organisation verlangt Google für diesen Bereich eine Prüfung der App.

Unter **Quellen** steht dann „Mit Microsoft 365 verbinden“ oder „Mit Google verbinden“. Nach der Anmeldung legt Belegt
das Postfach mit der Adresse des Kontos an. Gespeichert ist nur das Refresh-Token, verschlüsselt wie ein Passwort; vor
jedem Abruf holt Belegt damit ein Access-Token.
