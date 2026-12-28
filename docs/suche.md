---
title: "Dokumente suchen, filtern und als ZIP laden"
description: >-
  Volltextsuche mit ASN und Mail-Kürzeln, Filter, gespeicherte Ansichten, Mehrfachauswahl zum Sammeländern und Download als ZIP.
---

# Suchen und filtern

## Schnellsuche oben { #suche-oben }

1. Drück **„/“** oder klick in die Suche oben.
2. Tippe: Du siehst passende Dokumente (Volltext, beste zuerst) und Tags, Korrespondenten und Typen.
3. Ein Klick öffnet das Dokument oder das Archiv mit dem Filter; Enter das Archiv mit der Suche.

Im Archiv zeigt ein Textausschnitt mit markiertem Wort, warum ein Dokument gefunden wurde.

## Was die Volltextsuche findet { #suche }

- **Inhalte:** Dateiname, Titel, Korrespondent; Text aus PDFs, Office- und Textdateien.
- **Mails:** Absender, Betreff und Text; bei Anhängen Absender und Betreff ihrer Mail.
- **Ordnung:** Tags, Dokumenttyp, Werte der Felder vom Typ Text, Auswahl und Link, [Notizen](dokument.md#notizen) und Nummer und Verkäufer einer E-Rechnung.
- **Sprache:** deutsche Wortformen („Rechnungen“ findet „Rechnung“), Wortgruppen in Anführungszeichen, Ausschlüsse mit Minus.
- **Archivnummer:** `ASN 123` oder `123`.

## Filtern { #filter-und-suche }

Der Knopf **„Filter“** klappt die Filter auf. Was gilt, steht auch zugeklappt als Marke über der Liste; × nimmt einen
weg, „Filter zurücksetzen“ alle. Die Aufbewahrung (Pflicht, Frei, Im Eingang …) wählst du direkt daneben.

| Filter | Auswahl |
| --- | --- |
| Tags | durchsuchbare Liste mit Anzahl; zweiter Klick schließt aus; „Ohne Tag“; alle oder mindestens einer |
| Korrespondent, Dokumenttyp | durchsuchbare Liste mit Anzahl, auch „Ohne …“ |
| Eigenes Feld | gesetzt, Text enthält, oder von–bis (Betrag, Zahl, Datum) |
| Zeitraum | Tag der Entstehung oder des Eingangs: 7 oder 30 Tage, dieses oder letztes Jahr, eigene |
| Mail | siehe [Mails](#mails) |

- **Relative Zeiträume** bleiben relativ: „letzte 30 Tage“ meint immer heute rückwärts.
- **Links:** Suche, Filter, Sortierung, Liste oder Kacheln und Anzahl stehen in der Adresse; du kannst sie teilen oder als Lesezeichen ablegen.
- **In der Liste:** Ein Klick auf den Korrespondenten zeigt alle seine Dokumente.

### Sortieren

Nach Eingang, Titel, Entstehung oder Fristende, über „Sortierung“ oder die Spaltenköpfe Name, Aufbewahrung und Eingang
(zweiter Klick auf Eingang kehrt um). Mit Suchtext stehen die besten Treffer oben: erst die Archivnummer, dann Titel und
Dateiname, dann Text.

??? note "Sehr viele Treffer"
    Bei mehr als 3.000 Treffern vergleicht Belegt nur den Text der 3.000 neuesten. Kacheln auf der Startseite zeigen ohne
    eigene Wahl immer die neuesten.

## Mails filtern { #mails }

Der Knopf „Mail“ filtert nach dem Kopf. Dasselbe geht als Kürzel im Suchfeld, deutsch oder englisch.

| Filter | Kürzel | trifft |
| --- | --- | --- |
| Von | `von:mueller`, `from:mueller` | Absender: ganz, Domain (`von:@example.org`) oder Teil |
| An | `an:schmidt`, `to:schmidt` | Adressen aus „An“ und „Cc“ |
| Betreff | `betreff:"Angebot Dach"`, `subject:…` | diese Zeichenfolge im Betreff, ohne andere Wortformen |
| Mit Anhang | `anhang:ja`, `attachment:yes` | Mails mit Anhang, ohne eingebettete Bilder |

Alles gilt zugleich: `von:mueller an:schmidt anhang:ja Statik`. Höchstens 10 verschiedene Angaben je Suche.

- **Treffer** sind die Mails, nicht ihre Anhänge.
- **Nur Adressen:** „Müller“ mit `mueller@example.org` findest du mit `mueller`.
- **Anführungszeichen** für Werte mit Leerzeichen; unbekannte Kürzel bleiben Suchtext.
- **Zeitraum:** Tag der Entstehung oder des Eingangs, nicht Sendedatum.
- **Alte Mails:** „Cc“ fehlt bei früher archivierten; „An“ findet sie trotzdem.

!!! warning "Blindkopien in der Suche"
    Für Inhaber, Steuerberatung und Prüfer (in ihrem Zeitraum) trifft „An“ auch Empfänger aus
    [Umschlag](smtp-journal.md#umschlag) oder [Journalbericht](smtp-journal.md#journalberichte). Für Mitarbeiter und
    Tokens nie, auch nicht über Trefferzahl oder Ansicht. Ohne Kürzel findet niemand diese Empfänger.

## Gespeicherte Ansichten { #gespeicherte-ansichten }

**„Ansicht speichern“** legt Suche und Filter unter einem Namen ab. Sie steht in der Seitenleiste unter Archiv; unter
„Eigene Ansichten verwalten“ benennst, ordnest und löschst du sie.

- **Je Zugang:** jeder hat eigene, auch Steuerberatung und Prüfer.
- **Für alle:** Der Inhaber kann freigeben; die Steuerberatung sieht sie, der Prüfer nicht.
- **Nie mehr sehen:** Eine Ansicht zeigt nur, was der Zugang ohnehin sieht.
- **Keine Unterlagen:** Löschen geht jederzeit, Änderungen stehen im Audit-Log.

## Mehrere Dokumente auf einmal ändern

Eingang und Archiv zeigen 50 Dokumente je Seite (Archiv auch 25 oder 100). Wähle mit den Kästchen; beim Blättern beginnt
die Auswahl neu. Unten schwebt eine Leiste mit den Aktionen:

| Aktion | So geht es |
| --- | --- |
| Tags, Korrespondent, Typ | durchsuchbare Liste, ein Klick wirkt sofort; bei Tags ✓ alle, – manche |
| Feld, Einordnen, Zusammenfügen (PDF) | öffnen ein Formular |
| ZIP | [Als ZIP herunterladen](#zip) |

- **Neuer Name** in der Tag-Liste legt den Tag an. Das Ergebnis bleibt stehen, bis du es schließt.
- **Einordnen:** Art, Entstehung (auf Wunsch Eingangstag je Dokument), Titel, Korrespondent.
- **Nur Eingang:** Ohne „Auch schon eingeordnete neu einordnen“ überspringt Belegt die übrigen; mit Häkchen kommt eine neue Version.
- **Alles oder nichts:** Scheitert eines (etwa gelöscht), ändert sich nichts, und Belegt nennt Dokument und Grund.

### Als ZIP herunterladen { #zip }

Jede Rolle wählt Dokumente und lädt sie mit „… als ZIP herunterladen“. Darin liegen die Originale unverändert unter
lesbaren Namen: Archivnummer, Tag, Titel, etwa `ASN0042-2026-03-14-Rechnung Telekom.pdf`.

- **Grenzen:** höchstens 200 Dokumente und 2 GB. Für ganze Zeiträume ist der [Z3-Export](pruefung.md) da.
- **Zeichen,** die Dateisysteme nicht erlauben, auch Richtungszeichen, werden `_`; gleiche Namen bekommen „ (2)“.
- **Fehlendes** (gelöscht, fehlend, Hash passt nicht) steht in `nicht-enthalten.txt`.
- **Sicht:** Mitarbeiter und Prüfer bekommen nur, was sie sehen.
- **Protokoll:** Das Audit-Log hält nichts fest; ist das [Zugriffsprotokoll](zugriffsprotokoll.md) an, steht je Dokument ein Eintrag.

Per Mail verschicken geht bewusst nicht: Der Mailversand ist für [Benachrichtigungen](benachrichtigungen.md) ohne Inhalte
gebaut; Originale an beliebige Adressen wären ein Weg aus dem Archiv ohne Protokoll.
