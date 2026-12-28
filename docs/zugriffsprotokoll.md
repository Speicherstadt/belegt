---
title: "Zugriffsprotokoll: wer hat was geöffnet?"
description: >-
  Optional festhalten, wer Dokumente öffnet oder herunterlädt: Datenschutz vorher klären, Fristen, Einträge und Verhalten bei Fehlern.
---

# Zugriffsprotokoll { #zugriffsprotokoll }

Das Audit-Log enthält nur Änderungen. Wer ein Dokument öffnet oder herunterlädt, hält Belegt erst fest, wenn der Inhaber
es unter **Zugänge › Zugriffsprotokoll** einschaltet. Vorgabe ist **aus**.

!!! warning "Vorher klären, mit einer Fachperson für Datenschutz oder Arbeitsrecht"
    Belegt gibt darauf keine Antwort:

    - auf welcher Rechtsgrundlage und zu welchem Zweck, denn es enthält personenbezogene Daten,
    - ob ein Betriebsrat zu beteiligen ist und wie die Beschäftigten informiert werden,
    - wie lange die Einträge nötig sind. Belegt schlägt 30 Tage vor, möglich sind 1 bis 3650.

## Was ein Eintrag enthält

Person, API-Token oder Workflow, Dokument, Zeitpunkt und Art. Sonst nichts: keine IP-Adresse, kein Gerät, keinen
Suchbegriff. Gespeichert sind nur Verweise, keine Namen.

- **Sehen** darf es nur der Inhaber: die letzten Einträge am Dokument unter **Verlauf**, alle unter **Zugänge › Zugriffe ansehen** mit Filter.
- **Hinweis für alle anderen:** Sie sehen auf jeder Seite, dass und wie lange protokolliert wird, auch vor dem ersten Dokument.

## Wann ein Eintrag entsteht

| Zugriff | Eintrag |
| --- | --- |
| Dokument, Mail, Text, Notizen, Verlauf, Nachweis, Vorschau, Suche im Dokument, Vorschläge; Tags und Felder setzen | „Geöffnet“, einer je zehn Minuten, Person und Dokument |
| Original, enthaltene Mail, durchsuchbares PDF, Ansicht als PDF | einer je Download |
| [ZIP](suche.md#zip) | einer je Dokument, dessen Datei darin liegt |
| [Z3-Export](pruefung.md) | einer je Dokument mit Datei oder Angaben in den Tabellen |
| [„Öffnen mit …“](schnittstelle.md#öffnen-mit-einer-anderen-app) | einer beim Anlegen des Links, danach ist die Person unbekannt |
| Mail [zurücklegen](mail-aktionen.md#zuruecklegen) | „Zum Zurücklegen an ein Postfach gesendet“, einer je Versuch |
| API-Token | wie eine Person, unter dem Namen des Tokens |
| [MCP](schnittstelle.md#ki-assistenten-mcp) | „Über MCP gelesen“, einer je zehn Minuten, Token und Dokument |
| [Workflow](workflows.md#original-an-adresse-senden) mit Original | einer je Weitergabe, auch beim zweiten Versuch |

- **Zehn Minuten:** Eine Seite lädt Angaben, Mail, Text, Verlauf und jede Vorschauseite einzeln. Das ist ein Öffnen. Die Zeit zählt ab dem ersten Eintrag.
- **`protokoll.csv`** im Z3-Export enthält auch Mails, deren Dokument nicht im Zeitraum liegt.
- **Zurücklegen:** Ein Versuch zählt, sobald die Mail zum Mailserver geht, auch bei Ablehnung. Lag sie schon dort oder scheitert die Verbindung, keiner. Das Postfach steht nur im Audit-Log.
- **MCP:** auch wenn `dokument_ordnen` die Werte zurückgibt.
- **Workflow:** „Senden versucht, noch ohne Antwort des Empfängers“ heißt: Belegt weiß nicht, ob das Original ankam.
- **Kein Eintrag:** abgelehnte Anfragen (`403`, `404`), [nicht herausgegebene](mitarbeiter-mails.md#blindkopien) Originale, Listen, Archivsuche mit Vorschaubildern. Abrufe [geteilter Links](teilen.md) stehen im Audit-Log.

## Ohne Eintrag keine Datei

Lässt sich ein Zugriff nicht eintragen, gibt Belegt nichts heraus und antwortet mit `503`: Ein ZIP bricht ab, eine Mail
geht nicht ins Postfach, ein Workflow versucht es später.

??? note "Einzelheiten zum Fehlerfall"
    - **Z3-Export:** trägt alles aus den Tabellen ein, bevor er das erste Byte sendet, sonst `503`; die Dateien einzeln, notfalls Abbruch. Ein Abbruch kann Einträge zu nicht angekommenen Mails hinterlassen, nie Inhalt ohne Eintrag.
    - **Tags und Felder:** Die Änderung ist trotz `503` gespeichert (`code`: `saved_not_logged`) und steht im Audit-Log.
    - **Datenbank nur lesbar** (etwa Speicher voll): Belegt gibt bei eingeschaltetem Protokoll keine Dokumente heraus, und ausschalten geht nicht. Zuerst muss die Datenbank wieder schreiben.

## Löschen und Sicherungen

- **Frist:** Der Worker löscht jeden Eintrag danach, auch wenn das Protokoll aus ist. Eine kürzere Frist löscht Älteres sofort, eine längere gilt auch für Vorhandenes.
- **Kette:** Das Protokoll liegt in einer eigenen Tabelle neben der Hash-Kette; sie bleibt beim Löschen gültig.
- **Gelöschte Dokumente, entzogene Zugänge:** Einträge bleiben bis Fristende, sonst ließe sich die Spur entfernen.
- **Audit-Log:** wer das Protokoll ein- oder ausgeschaltet und welche Frist gewählt hat. Auch die [Verfahrensdokumentation](verfahrensdoku.md) nennt es.
- **Sicherung:** Der [Backup-Container](sicherung.md) lässt die Einträge weg, weil er Stände bis zu elf Jahre aufhebt. Nach dem Wiederherstellen ist es leer; an/aus und Frist kommen aus der Sicherung.

!!! warning "Andere Kopien behalten die Einträge länger"
    Eigenes `pg_dump` ohne `--exclude-table-data=public.zugriffe`, `pg_basebackup`, ein WAL-Archiv, Kopien oder Snapshots
    von Volume oder Maschine. Wähle deren Aufbewahrung entsprechend.

**Sprachmodell:** Ist eines [eingerichtet](einordnen.md#vorschläge-eines-sprachmodells), schickt der Worker ihm den Text
neuer Dokumente. Das steht nicht im Protokoll, denn keine Person und kein Token greift zu; Modell und Server nennt die
Verfahrensdokumentation.
