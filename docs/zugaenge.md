---
title: "Zugänge für Mitarbeiter und Steuerberatung"
description: >-
  Personen einladen: Rollen Inhaber, Steuerberatung, Prüfer und Mitarbeiter, Sichtbereich nach Tags, Typen und Korrespondenten.
---

# Zugänge

Der Inhaber lädt weitere Personen ein und legt fest, was jede sieht und darf.

**Häufig gesucht:** [Person einladen](#person-einladen) · [Rollen](#rollen) · [Sichtbereich](#sichtbereich) · [Passwort vergessen](anmeldung.md)

## Person einladen

1. Öffne **Zugänge** und lade die Person mit einer Rolle ein.
2. Für Mitarbeiter wählst du Recht und [Sichtbereich](#sichtbereich).
3. Schick den Link. Er gilt 72 Stunden und einmal.

## Rollen

| Rolle | Sieht | Darf |
| --- | --- | --- |
| Inhaber | alles | alles; genau einer, das erste Konto |
| Steuerberatung | alles | lesen, Löschungen als zweite Person bestätigen, Notizen |
| Prüfer | Dokumente seines [Zeitraums](pruefung.md#prüferzugang-z1) | lesen, Z3-Export, Prüfung |
| Mitarbeiter | Dokumente seines Sichtbereichs | lesen; mit Recht „bearbeiten“ auch aufnehmen und ordnen |

**Entziehen** steht bei jedem Konto außer dem Inhaber: Seine Sitzungen enden, anmelden geht nicht mehr. Im Protokoll und
in der [Verfahrensdokumentation](verfahrensdoku.md) bleibt es mit dem Tag des Entzugs.

Anmeldung, zweiter Faktor und vergessene Passwörter: [Anmeldung absichern](anmeldung.md).

## Mitarbeiter { #mitarbeiter }

Recht und Sichtbereich wählst du beim Einladen und änderst sie später mit **Sichtbereich ändern**. Das gilt sofort und
steht mit dir im Protokoll.

| Recht | Darf |
| --- | --- |
| lesen | Dokumente öffnen und herunterladen, Notizen lesen |
| bearbeiten | zusätzlich aufnehmen, einordnen, Tags, Typ, Korrespondent und Felder setzen (auch mehrere), Notizen schreiben |

### Sichtbereich festlegen { #sichtbereich }

Er besteht aus erlaubten Tags, Dokumenttypen und Korrespondenten ([Tags und Felder](ordnung.md)) und
[Mailadressen](mitarbeiter-mails.md#eigene-mails).

- **Innerhalb einer Art** genügt einer davon, **zwischen den Arten** müssen alle passen. Eine Art ohne Auswahl schränkt nicht ein.
- **Ausgeschlossene Tags:** Ein Dokument damit sieht er nie, auch keine Mail, in der es steckt, auch nicht über eine angehängte Mail.
- **Auch Dokumente ohne Tag, Typ und Korrespondent:** etwa damit er den Eingang mit abarbeitet.

!!! warning "Ausgeschlossene Tags nicht gedankenlos löschen"
    Löschst du einen, verlieren seine Dokumente ihn, und der Mitarbeiter sieht sie, wenn sie sonst passen. Belegt weist
    beim Löschen darauf hin.

### Beispiele

| Gewünscht | Sichtbereich |
| --- | --- |
| alles außer Personalunterlagen | ausgeschlossener Tag „Personal“, sonst nichts |
| Eingangsrechnungen von Projekt X | Typ „Eingangsrechnung“ und Tag „Projekt X“ |
| Rechnungen der Stadtwerke und der Telekom | Korrespondenten „Stadtwerke“ und „Telekom“ |
| nur die eigenen Mails | Mailadresse `mia@example.org` und „Nur diese Mails zeigen“ |
| Projekt X und die eigenen Mails | Tag „Projekt X“ und Mailadresse `mia@example.org` |

### Was außerhalb liegt, gibt es nicht

Ein Dokument außerhalb findet er weder in Liste, Suche und Startseite noch über seine Adresse (`404`).

- **Zahlen** bei Tags, Typen und Korrespondenten zählen nur seine Dokumente.
- **Ähnliches, Ableitungen, Mails** zeigen nur, was in seinem Sichtbereich liegt.
- **Listen:** Er sieht die erlaubten Tags, Typen und Korrespondenten, oder alle außer ausgeschlossenen Tags, wenn nichts gewählt ist. Vorschläge nennen nur diese.
- **[Regeln](einordnen.md#regeln)** schlagen ihm zu einem Anhang nur etwas vor, wenn er auch dessen Mail sieht; ebenso das Sprachmodell.

### Mail und Anhänge nur gemeinsam

Die `.eml` enthält ihre Anhänge. Er sieht eine Mail deshalb nur, wenn alles darin in seinem Sichtbereich liegt, über alle
Ebenen, auch ein schon [vorhandenes Dokument](eingang.md#doppelte-dateien). Bei
[eigenen Mails](mitarbeiter-mails.md#eigene-mails) genügt die Mailadresse.

Einen sichtbaren Anhang einer Mail außerhalb findet die Suche nur über seinen Text, nicht über Absender und Betreff. Für
Prüfer gilt dasselbe mit ihrem Zeitraum.

### Ändern mit Recht „bearbeiten“

- **Nur im Sichtbereich:** Eine Änderung, nach der das Dokument außerhalb läge, lehnt Belegt ab und ändert nichts; das darf nur der Inhaber.
- **Keine neuen Mails:** Ebenso, wenn er danach eine Mail sähe, die er bisher nicht sieht.
- **Korrespondent** nur aus seiner Liste; den vorhandenen darf er lassen.
- **Eigene Uploads** sieht er, bis sie Tag, Typ oder Korrespondent bekommen; danach gilt sein Sichtbereich.
- **Doppelter Upload** eines unsichtbaren Dokuments: Er erfährt nur, dass es vorliegt, ohne Archivnummer.

## Was Mitarbeiter nie dürfen

| Bereich | Verboten |
| --- | --- |
| Aufbewahrung | Löschung beantragen oder bestätigen, verlängern, Sperren, Fristen |
| Prüfung | Prüfung, Z3-Export |
| Dokumente | Seiten bearbeiten, teilen per Link, „Öffnen mit …“, Mails importieren oder zurücklegen |
| Einrichtung | Listen anlegen oder ändern, Regeln, Workflows, Quellen, Paperless-Import, Einstellungen, Zugänge |
| Schnittstellen | API-Tokens, Webhooks, MCP; Tokens bekommen sie nicht |

- **Blindkopien:** Empfänger aus dem [Umschlag](smtp-journal.md#umschlag) (BCC) sieht und findet er nie; Cc sieht er.
- **Berichte:** Statt eines [Journalberichts](smtp-journal.md#journalberichte) lädt er die enthaltene Mail; für Originale mit `Bcc` gilt [eine Regel](mitarbeiter-mails.md#blindkopien).
- **Eigenes Konto:** Den zweiten Faktor pflegt jede Rolle.
- **API-Tokens** gehören dem Inhaber und sehen alle Dokumente, aber keine Umschlag-Empfänger. Wer die Ausgabe des Programms dahinter liest, weiß Belegt nicht.

## Wie Belegt das durchsetzt { #durchsetzung }

Die Sicht ist eine Bedingung in derselben Datenbankabfrage wie die Liste, keine Auswertung je Dokument danach. Ein
Mitarbeiter wartet kaum länger als der Inhaber.

??? note "Für Prüfende und Entwickelnde"
    - **Eine Stelle** entscheidet über Zeitraum und Sichtbereich (`server/access/document-visibility.ts`), vor jedem Aufruf unter `/api/dokumente/:id/…`.
    - **Positivliste:** Was ein Mitarbeiter aufrufen darf, steht in `server/access/employee-permissions.ts`; alles andere lehnt der Server ab.
    - **Test:** prüft jede Route mit einem Dokument außerhalb; eine neue fällt auf, bis sie eingeordnet ist. `server/access/visibility-performance.test.ts` misst das bei einigen hundert Dokumenten.

??? note "Langsame Startseite bei sehr großen Archiven"
    Mit 60.000 Dokumenten brauchen Startseite und Tags eines Mitarbeiters mit Mailadressen rund eine Sekunde länger, weil
    Postgres die Abfrage erst übersetzt (JIT); die Liste läuft ohne. Abschalten: `ALTER DATABASE belegt SET jit = off;`
