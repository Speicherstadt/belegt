---
title: "Schnittstellen für Programme"
description: >-
  API-Tokens, „Öffnen mit …“, Webhooks mit Signatur und MCP für KI-Assistenten: wie andere Programme Belegt nutzen.
---

# Schnittstelle für andere Programme

Andere Programme nutzen Belegt über offene Schnittstellen. Die Beschreibung als OpenAPI 3.1 liegt ohne Anmeldung
unter `/api/openapi.json`; alle Aufrufe stehen in [REST-API](api.md).

## API-Tokens

Unter **Quellen › Schnittstelle** legt der Inhaber ein Token an und kopiert es einmal (Knopf „Kopieren“). Das Programm
schickt es als `Authorization: Bearer belegt_…`. Mit dem Recht **Lesen** liest es Dokumente, Originale, Mails und
Verlauf und fragt, [welche Mails schon im Archiv liegen](api.md#mails-im-archiv-finden), mit **Lesen, aufnehmen und
einordnen** nimmt es zusätzlich Dateien und Mails auf und ordnet ein.

Löschen, bestätigen und Einstellungen ändern kann kein Token, und die [Empfänger im Umschlag einer
Mail](smtp-journal.md#umschlag) (BCC) sieht keins und findet auch keins über `mailTo` oder `an:`; statt eines
[Journalberichts von Exchange](smtp-journal.md#journalberichte) liest es die enthaltene Mail, und Originale mit
Blindkopien bekommt es [nicht](#originale-mit-blindkopien). Im Protokoll steht `token:<Name>`.

Ist das [Zugriffsprotokoll](zugriffsprotokoll.md#zugriffsprotokoll) an, steht dort auch jedes Dokument, das ein Token
liest, auch über MCP.

### Originale mit Blindkopien { #originale-mit-blindkopien }

Nennt das Original einer Mail Blindkopien (eine Zeile `Bcc` im Kopf, etwa bei Mails aus „Gesendet“), bekommt ein Token
die Datei nicht (`403` mit `code: "bcc"`), auch nicht mit dem Recht zum Schreiben. Dasselbe gilt für eine Mail, die sich
nicht sicher lesen lässt.

Angaben, Text und Anhänge der Mail liest es weiter; im ZIP steht der Grund in `nicht-enthalten.txt`. Die ganze Regel
steht unter [Mails und Mitarbeiter](mitarbeiter-mails.md#blindkopien).

Wer wirklich alle Originale braucht, etwa für einen Umzug oder eine Kopie an einem zweiten Ort, nimmt kein Token, sondern
die [Sicherung](sicherung.md#sichern) oder den [Z3-Export](pruefung.md#datenträger-für-die-betriebsprüfung-z3), den der Inhaber
herunterlädt.

## Öffnen mit einer anderen App

Mit `OEFFNEN_MIT_NAME` und `OEFFNEN_MIT_URL` zeigt die Seite einer Office- oder Textdatei den Knopf „Öffnen mit
<Name>“, etwa für ein Office im Browser:

```bash
OEFFNEN_MIT_NAME=Office im Browser
OEFFNEN_MIT_URL=https://office.firma.de/oeffnen?datei={url}&name={name}
```

Beim Klick legt Belegt einen Link auf das Original an und öffnet die Adresse in einem neuen Tab, mit dem Link für
`{url}` und dem Dateinamen für `{name}`.

Über den Link holt die App die Datei ohne Anmeldung, zehn Minuten lang und nur dieses eine Dokument, aber keine Mail
[mit Blindkopien](mitarbeiter-mails.md#blindkopien); nur ihr Origin darf die Antwort im Browser lesen. Inhaber und
Steuerberatung dürfen das, der Prüfer nicht. Wer wann einen Link anlegte, steht im Protokoll, der Link selbst nicht.

Die App bearbeitet eine Kopie. Was sie speichern will, nimmt sie als neues Dokument mit einem API-Token auf; das Original
bleibt unverändert.

## KI-Assistenten (MCP)

Unter `/api/mcp` spricht Belegt das Model Context Protocol (Streamable HTTP, ohne Sitzung), mit einem API-Token in
derselben Kopfzeile. Ein Assistent kann damit suchen (`dokumente_suchen`), Angaben und Text lesen (`dokument_lesen`,
`dokument_text`), jeweils mit Archivnummer, Tags, Dokumenttyp, Korrespondent und Feldern, und die vorhandenen Tags,
Dokumenttypen, Korrespondenten und Felder abfragen (`ordnung_listen`) und die Notizen eines Dokuments lesen
(`notizen_lesen`).

Mit dem Recht **schreiben** nimmt er Dateien auf, ordnet ein, setzt Tags, Dokumenttyp, Korrespondent und Feldwerte und
schreibt Notizen (`dokument_aufnehmen`, `dokument_einordnen`, `dokument_ordnen`, `notiz_schreiben`). Neue Tags, Typen,
Korrespondenten oder Felder anlegen, Notizen zurückziehen und Dokumente löschen kann er nicht.

Ein Token mit dem Recht **lesen** bekommt die schreibenden Werkzeuge gar nicht erst angezeigt (`tools/list`); mit einer
Sitzung statt Token schreibt nur der Inhaber.

| Werkzeug | Eingaben | Schreibt |
| --- | --- | --- |
| `dokumente_suchen` | `suche` (bis 500 Zeichen, Volltext und [Kürzel für Mails](suche.md#mails) wie im Archiv), `mailFrom`, `mailTo`, `mailSubject`, `mailAttachment` (`true`), `gruppe` (`offen`, `pflicht`, `freiwillig`, `frei`, `loeschbar`, `geloescht`), `limit` 1 bis 100 (Vorgabe 20) | nein |
| `dokument_lesen` | `id` | nein |
| `dokument_text` | `id`, `von` (ab Zeichen, Vorgabe 0), `laenge` 1 bis 50 000 (Vorgabe 20 000): der Text kommt in Stücken | nein |
| `ordnung_listen` | – | nein |
| `notizen_lesen` | `id` | nein |
| `dokument_aufnehmen` | `dateiname`, `inhalt` als Base64 (bis 100 MB); liegt die Datei schon im Archiv, kommt der Hinweis auf das vorhandene Dokument | ja |
| `dokument_einordnen` | `id`, `art`, `entstanden`, bei `freiwillig` dazu `freiwilligBis` | ja |
| `dokument_ordnen` | `id`, `tagsHinzu` und `tagsWeg` (je bis 50), `dokumenttyp`, `korrespondent`, `felder`; `null` entfernt, Beträge in Cent oder `1.234,56` | ja |
| `notiz_schreiben` | `id`, `text` (1 bis 5000 Zeichen) | ja |

In Claude Code etwa:

```bash
claude mcp add --transport http belegt https://belegt.example/api/mcp --header "Authorization: Bearer belegt_…"
```

## Webhooks

Ein Webhook meldet einer Adresse per `POST`, wenn ein Dokument aufgenommen, eingeordnet oder gelöscht wurde oder ein
[Workflow](workflows.md) es meldet (`dokument.workflow`, mit `workflow`: seinem Namen), ab dem Anlegen und der Reihe
nach:

```json
{ "id": 42, "art": "dokument.eingeordnet", "dokumentId": "…", "zeitpunkt": "2026-11-14T10:00:00.000Z" }
```

Die Nachricht enthält keinen Inhalt; den holt das Programm mit seinem Token. Die Kopfzeile `X-Belegt-Signatur` ist
`sha256=` und der HMAC-SHA256 des Rumpfs mit dem Geheimnis (`whsec_…`), das beim Anlegen einmal erscheint.

Antwortet die Adresse nicht mit 2xx, versucht Belegt es alle 15 Sekunden wieder und hält bis dahin die folgenden
Ereignisse zurück; ein Ereignis kommt also nicht doppelt und nicht außer der Reihe, solange der Empfänger nicht 2xx
meldet, ohne es verarbeitet zu haben. Den letzten Fehler zeigt die Liste.

Zugestellt wird vom Worker, das Geheimnis liegt verschlüsselt (braucht `BELEGT_SCHLUESSEL`).

Name, Adresse und Arten lassen sich ändern; das Geheimnis bleibt dabei gleich. Ändert sich Adresse oder Art, stellt
Belegt der neuen Adresse auch Ereignisse zu, die dem Webhook noch fehlen (seit dem Anlegen), bewusst so; was schon
zugestellt ist, kommt nicht noch einmal.

Entfernen geht nur, solange noch nichts zugestellt wurde: Die Zustellungen sind ein Protokoll, das sich nicht löschen
lässt. Danach hilft nur Deaktivieren.

Signatur prüfen, etwa in TypeScript:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";
const erwartet = `sha256=${createHmac("sha256", geheimnis).update(rumpf).digest("hex")}`;
const echt = timingSafeEqual(Buffer.from(erwartet), Buffer.from(kopfzeile));
```
