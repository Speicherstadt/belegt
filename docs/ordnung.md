---
title: "Tags, Korrespondenten und eigene Felder"
description: >-
  Ordne dein Archiv mit Korrespondenten, Tags, Dokumenttypen und eigenen Feldern, mit Zuordnungsregeln und gelernten Vorschlägen.
---

# Tags und Felder

Neben der Art, die die [Frist](fristen.md) bestimmt, ordnest du Dokumente mit Korrespondenten, Tags, Dokumenttypen und
eigenen Feldern. Verwaltet werden sie auf der Seite **Tags und Felder**, mit vier Reitern. Ein Feld filtert die Liste
nach Namen.

## Schnell anlegen

Fehlt ein Tag, Korrespondent oder Typ, legst du ihn mit **„+ Neu“** unter der Auswahl im Dokument an und setzt ihn
gleich. Farbe und Zuordnungsregel änderst du später auf der Seite.

## Die vier Arten

| Art | Wofür | Je Dokument |
| --- | --- | --- |
| [Korrespondent](#korrespondenten) | von wem oder an wen, etwa „Stadtwerke“ | höchstens einer |
| [Tag](#tags) | freies Merkmal, etwa „Steuer 2026“ | beliebig viele |
| [Dokumenttyp](#dokumenttypen) | was es ist, etwa „Vertrag“ | höchstens einer |
| [Eigenes Feld](#eigene-felder) | ein Wert, etwa Vertragsnummer | je Feld ein Wert |

Das sind Metadaten, nicht das Original: Sie lassen sich ändern, aber jede Änderung steht mit Person und Zeitpunkt im
Audit-Log und im Verlauf.

- **Anlegen:** nur der Inhaber.
- **Zuweisen:** auch [Mitarbeiter](zugaenge.md#mitarbeiter) mit „bearbeiten“ in ihrem Sichtbereich.
- **Sehen:** auch Steuerberatung und Prüfer.

## Korrespondenten

Namen sind ohne Unterschied zwischen Groß- und Kleinschreibung eindeutig. Beim Einordnen schlägt das Feld vorhandene
vor; „stadtwerke“ landet bei „Stadtwerke“. Der Inhaber setzt oder entfernt ihn auch ohne neue Einordnung.

- **Versiegelt:** Die Einordnung behält den Namen von damals. Umbenennen ändert nur die Liste: Archiv, Suche und Filter zeigen den neuen.
- **Zusammenführen:** macht aus zwei Schreibweisen eine; Dokumente, Regeln und Workflows bekommen die verbleibende.
- **Löschen:** nur solange kein Dokument im Archiv ihn hat, sonst zusammenführen. Gelöschte Dokumente stehen nicht im Weg: Ihre Zuordnung entfernt Belegt (wie beim Löschen eines Tags), der Name bleibt in ihrer Einordnung.
- **Z3-Export:** „Korrespondent“ (versiegelt) und „Korrespondent (Liste)“ mit heutigem Namen ([Prüfung](pruefung.md#datenträger-für-die-betriebsprüfung-z3)). Jede Umbenennung steht im Protokoll.

??? note "Aus Versionen vor der Liste"
    Freitexte aus alten Einordnungen hat Belegt beim Update als Einträge angelegt und zugeordnet, ohne die versiegelten
    Einordnungen zu ändern.

## Tags

Name ohne Unterschied zwischen Groß- und Kleinschreibung eindeutig, Farbe aus fester Auswahl; die Schrift hat auf hell
und dunkel mindestens 4,5:1 Kontrast. Umbenennen geht jederzeit. Löschen entfernt nur die Zuordnungen, jede einzeln im
Audit-Log; die Dokumente bleiben.

## Dokumenttypen

Ein Dokumenttyp ist getrennt von der Art: Die Frist richtet sich allein nach der Art. Er kann eine **Vorgabe-Art** haben
(etwa „Kontoauszug“ → Buchungsbeleg), die erst gilt, wenn du einordnest.

## Eigene Felder

Der Typ ist ab dem Anlegen fest.

| Typ | Wert |
| --- | --- |
| Text | bis 1000 Zeichen |
| Zahl | ganze Zahl |
| Betrag | Euro in ganzen Cent; Eingabe wie `1.234,56` |
| Datum | Tag |
| Ja/Nein | ja oder nein |
| Auswahl | festgelegte Option; eine genutzte lässt sich nicht entfernen |
| Link | Adresse mit `http` oder `https` |

- **Prüfung** auf dem Server. Ein leerer Wert entfernt ihn.
- **Löschen** eines Felds löscht seine Werte, jeden einzeln im Audit-Log.
- **Speichern:** im Dokument beim Verlassen oder mit Enter, nur bei Änderung. Passt die Eingabe nicht, steht der Grund am Feld; Belegt fragt, bevor sie verloren geht.

## Zuordnungsregeln

Jeder Korrespondent, Tag und Typ kann eine Regel haben, wie in Paperless-ngx. Sie prüft beim Eingang einmal Dateiname,
Mailkopf und Text. Was passt, ist ein [Vorschlag](einordnen.md#vorschläge); gesetzt wird erst mit „Übernehmen“. Ändert
sich eine Regel, prüft Belegt den Eingang neu.

| Zuordnung | trifft, wenn der Text … |
| --- | --- |
| Keine | nie, auch nicht gelernt |
| Irgendein Wort | eines der Wörter als ganzes Wort enthält |
| Alle Wörter | jedes Wort enthält, in beliebiger Reihenfolge |
| Exakt | genau diese Zeichenfolge als ganze Wörter enthält |
| Regulärer Ausdruck | auf den Ausdruck passt (JavaScript, Unicode) |
| Unscharf | dem Text an einer Stelle zu mindestens 90 % gleicht (Tippfehler, „Telekon“) |
| Automatisch | Vorgabe: kein Text, Belegt lernt aus deinen Einordnungen |

- **Wörter in Anführungszeichen** gelten zusammen.
- **Reguläre Ausdrücke** bricht Belegt nach 0,1 Sekunden ab (der Vorschlag nennt die Regel); nicht übersetzbare nimmt es nicht an.
- **Unscharf:** Satzzeichen zählen nicht, höchstens 100 Zeichen, geprüft in den ersten 10 000 des Dokuments.
- **Schreibung:** „Groß- und Kleinschreibung ignorieren“ ist vorgegeben; Wortgrenzen gelten auch für Umlaute.
- **Mehrere Treffer:** Bei Korrespondenten und Typen der erste nach Namen, bei Tags alle.

## Gelernte Vorschläge

Aus den eingeordneten Dokumenten lernt Belegt, welche Wörter zu welchem Korrespondenten, Typ, Tag und welcher Art
gehören, ohne fremden Dienst (naiver Bayes). Der Worker lernt neu, höchstens alle zehn Minuten.

Ein Vorschlag kommt nur, wenn

- mindestens 10 Dokumente eingeordnet sind und mindestens 3 davon den Wert haben,
- der Korrespondent, Typ oder Tag auf „Automatisch“ steht (die Art lernt Belegt immer)
- und Belegt zu mindestens 80 % sicher ist.

Er nennt, woraus er lernt, etwa „Korrespondent Stadtwerke (wie 7 Dokumente; Wörter: abschlag, strom)“. Die Art trägt
„Übernehmen“ nur ins Formular.

??? note "Gelerntes und Löschung"
    Es ist aus Inhalten abgeleitet, lässt sich neu erzeugen und steht deshalb nicht im Audit-Log. Mit jeder bestätigten
    Löschung verwirft Belegt es ganz und lernt neu; Postgres lehnt ein Modell ab, dessen Beispiele vor der Löschung
    gelesen wurden. So bleibt nichts Gelöschtes im Gelernten (GoBD: keine Unterlage; DSGVO: keine Kopie).

## Vorschläge und Eingangsordner

[Regeln](einordnen.md#regeln) schlagen auch Tags, Korrespondent, Typ und Feldwerte vor, das
[Sprachmodell](einordnen.md#vorschläge-eines-sprachmodells) vorhandene Tags und Typen. Mit `EINGANG_ORDNER_TAGS=true`
werden Unterordner des [Eingangsordners](eingang.md#eingangsordner) zu Tags.

## Nach der Löschung

Korrespondent, Tags, Typ und Feldwerte eines gelöschten Dokuments bleiben als Teil des Löschnachweises; neue lehnt
Postgres ab. Der aus der Datei gelesene Text verschwindet mit der Löschung, auch aus der Suche.

Suchen, filtern und als ZIP laden: [Suchen und filtern](suche.md).
