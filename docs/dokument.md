---
title: "Dokument: Vorschaubilder, durchsuchbares PDF, Seiten, Notizen, Ähnliches"
description: >-
  Was Belegt rund um ein einzelnes Dokument zeigt und anbietet: Vorschaubilder, durchsuchbare PDFs von Scans, Seiten bearbeiten, ohne das Original zu ändern, Notizen und ähnliche Dokumente.
---

# Dokument

## Aufbau der Seite

Links steht die Vorschau, groß und beim Scrollen stehend. Rechts teilen Reiter den Rest auf: **Einordnung** (Art,
Frist, Tags, Korrespondent, Felder, Mail, E-Rechnung; zugeklappt darunter Verlängerte Aufbewahrung, Angaben mit ASN und
Seiten), **Notizen**, **Weiteres** (Teilen, Weitergaben, Ableitungen,
ähnliche Dokumente, Löschung) und **Verlauf** (Verlauf und Nachweis). Der Reiter steht in der Adresse.

Kommst du aus dem Eingang oder dem Archiv, blätterst du mit ← und → (Knöpfe oder Pfeiltasten, solange du nicht tippst)
durch dieselbe Liste; „Zurück“ führt in die Liste mit ihren Filtern. Kommst du aus dem Eingang, gibt es einen
Hauptknopf „Einordnen und weiter“: Er ordnet das Dokument ein und öffnet gleich das nächste, nach dem letzten geht es
zurück in den Eingang. Enter in einem Feld löst aus dem Eingang „Einordnen und weiter“ aus. Aus dem Archiv bleibt
„Einordnen“ die Hauptaktion, „Einordnen und weiter“ steht daneben, wenn es ein nächstes Dokument gibt.

## Vorschau { #vorschau }

Die Seite eines Dokuments und die schnelle Vorschau aus den Kacheln zeigen ein PDF als **Seitenbilder**: Der Server
rastert jede Seite und liefert dazu ihren Text mit der Lage jedes Worts. Der Browser legt den Text unsichtbar über das
Bild, so lässt er sich markieren und kopieren. Jede Seite steht gleich in ihrer Größe da, Bild und Text laden, wenn
sie in Sichtweite kommt. Die Leiste darüber zeigt die Seite, die du gerade siehst, in einem Feld („Seite 3 von 12“;
eine andere Nummer und Enter springt dorthin), blättert mit den Pfeilen (auf dem Handy rollst du), zoomt in Stufen von
50 bis 400 % (ein Klick auf die Prozentzahl passt wieder auf die Breite ein, „Ganze Seite“ zeigt am großen Bildschirm
die ganze Seite), dreht die Ansicht in Viertelschritten und druckt die Seiten. Die Datei bleibt dabei unverändert.
Ist die Leiste zu schmal, findest du Knöpfe wie „Drucken“ unter „Mehr“. Mit Escape schließt du die Auswahl.
In der schnellen Vorschau schließt ein zweites Escape den Dialog.
Auf der Dokumentseite findest du „Original herunterladen“ über der Vorschau. In der Kachelansicht kannst du die
Datei mit „Herunterladen“ direkt an der Kachel speichern.

Das Suchfeld (auf dem Handy hinter der Lupe) sucht im
Text des ganzen Dokuments, ohne Rücksicht auf Groß- und Kleinschreibung, markiert alle Treffer und springt mit Enter
von einem zum nächsten („3 von 12“). Genauso erscheinen die
[Ansicht](eingang.md#ansicht-von-office-dateien) einer Office-Datei und das
[durchsuchbare PDF](#durchsuchbares-pdf) eines Scans.

Das PDF selbst erreicht den Browser dabei nicht, es gibt es nur noch als Download. Gelesen wird es auf dem Server in
einem eigenen Arbeitsprozess mit Zeit- und Speichergrenze ([`betrieb.md`](betrieb.md#pdfs-lesen)). Lässt sich ein PDF
nicht zeigen, steht statt der Seiten der Grund: Es ist mit einem Passwort geschützt, beschädigt, zu groß (über 64 MiB),
oder das Rastern braucht zu viel Zeit oder Speicher. Das Original bleibt davon unberührt und lässt sich herunterladen.

## Vorschaubilder

Eingang und Archiv zeigen vor dem Namen ein kleines Bild der ersten Seite; „Kacheln“ zeigt die Dokumente als größere
Bilder nebeneinander, mit den Tags auf dem Bild, Korrespondent, Typ und den Knöpfen „Öffnen“, „Vorschau“ (PDF und Bilder, in einem Dialog) und „Herunterladen“; Treffer einer Suche sind im Namen markiert; „Kompakt“ zeigt kleinere Kacheln ohne Knöpfe, damit mehr auf einen Blick passt; „Liste“ wieder als Tabelle. Die Wahl merkt sich der Browser.

Der Worker erzeugt die Bilder kurz nach dem Eingang: aus PDFs, aus JPEG
und PNG und bei Office-Dateien aus ihrer [Ansicht](eingang.md#ansicht-von-office-dateien). Mails, Textdateien, WebP,
TIFF und HEIC bekommen keins, dort steht das Kürzel des Formats. Ein Vorschaubild ist wie die Ansicht aus dem Original
abgeleitet, 300 Pixel breit und höchstens viermal so hoch (eine längere Seite wird dafür schmaler), ein PNG oder, bei Fotos und Scans, ein JPEG, und geht mit der Löschung mit; maßgeblich bleibt das Original. Bei PDFs und Office-Dateien zählt der Worker dabei die Seiten mit; die Kacheln zeigen sie (bei Dokumenten, deren Vorschaubild schon vor dieser Funktion entstand, fehlt die Zahl).

## Durchsuchbares PDF

Für Scans, also Bilder (JPEG, PNG, WebP) und PDFs ohne Textebene, erzeugt der Worker nach der
[Texterkennung](eingang.md#text-und-e-rechnungen) ein durchsuchbares PDF: jede Seite als Bild, der erkannte Text unsichtbar darüber,
sodass er sich suchen und markieren lässt. Die Seite des Dokuments zeigt dann die Seiten dieser Fassung mit dem
Hinweis, dass sie aus dem Original erzeugt ist, und bietet „Durchsuchbares PDF herunterladen“ neben „Original
herunterladen“.

Die Fassung ist ein PDF/A-2b (ISO 19005-2) mit sRGB-Farbprofil, XMP-Metadaten und eingebetteter Schrift (bei der
Entwicklung mit veraPDF geprüft). Tesseract schreibt Bild und Text, gescannte PDFs rastert Belegt vorher mit 300 dpi; so kommt nichts
aus dem Original hinein, was PDF/A verbietet. Das Original bleibt unverändert und maßgeblich, nur es steht im
[Z3-Export](pruefung.md#datenträger-für-die-betriebsprüfung-z3). Wie Ansicht und Vorschaubild ist die Fassung
abgeleitet, nicht versiegelt und geht mit der Löschung mit.

Keine Fassung bekommen Scans ohne erkannten Text, Scans mit mehr als 50 Seiten oder einer Seite über 50 Millionen
Bildpunkte (mit 300 dpi etwas größer als A2) und Fassungen über 50 MB; der Grund steht in der Datenbank, und der Worker
versucht es nicht noch einmal. Ein Scan, an dem Tesseract länger als zehn Minuten rechnet, wird abgebrochen.
`ARCHIVFASSUNG=false` schaltet die Fassungen ab ([`betrieb.md`](betrieb.md#texterkennung)).

### Scans über 50 Seiten { #lange-scans }

Von einem gescannten PDF liest die Texterkennung nur die ersten 50 Seiten. Hat es mehr, steht unter **Einordnung** in
der Karte „Angaben“, auch zugeklappt, wie viele Seiten gelesen sind und dass der Rest nicht durchsuchbar ist. Teile den Scan in
Stücke bis 50 Seiten ([Seiten bearbeiten](#seiten-bearbeiten)), wenn alles auffindbar sein soll. Die Seiten zählt der
Worker mit dem [Vorschaubild](#vorschaubilder); fehlt die Zahl, fehlt auch der Hinweis. Eine zu große Seite überspringt
die Texterkennung nicht: Dann bleibt das ganze PDF ohne Text, und dort steht „nicht lesbar“.

## Seiten bearbeiten

Auf der Seite eines PDFs zeigt die zugeklappte Karte **Seiten** im Reiter Einordnung jede Seite als kleines Bild. Dort drehst du einzelne Seiten,
entfernst ausgewählte oder teilst das PDF nach einer Seite in zwei. Mehrere PDFs fügst du über die Mehrfachauswahl in
Eingang oder Archiv zusammen: „Zusammenfügen“ in der Leiste öffnet darüber ein Panel, darin stehen sie in der
Reihenfolge deiner Klicks, die du mit den Pfeilen änderst.

Das Original bleibt dabei Byte für Byte, wie es ist. Jede Änderung legt ein **neues Dokument** an, mit eigener
Archivnummer und der Quelle „abgeleitet“; es kommt in den Eingang und wird wie jedes andere eingeordnet. Beim Teilen
entstehen zwei. Tags, Dokumenttyp und Felder der Quelle übernimmt es nicht von selbst, denn es kann etwas anderes
sein; „Tags und Felder der Quelle übernehmen“ setzt sie auf Wunsch.
Wer es sieht, richtet sich wie bei jedem Dokument nach seinen eigenen Tags, seinem Typ und Korrespondenten
([Mitarbeiter](zugaenge.md#mitarbeiter)): Übernimm sie, wenn dieselben Personen es sehen sollen wie die Quelle.

Auf beiden Seiten steht die Verknüpfung unter **Ableitungen**: „Abgeleitet aus …“ und „Daraus abgeleitet …“, mit
Operation, Person und Zeitpunkt. Sie ist wie das Dokument versiegelt und steht im Verlauf und im Audit-Log, samt den
Seiten und Drehungen. Aus einem gelöschten Dokument lässt sich nichts mehr ableiten; eine Ableitung bleibt mit ihrer
Quelle verknüpft, auch wenn diese später gelöscht wird.

Bearbeiten darf nur der Inhaber, und nur PDFs. Ein PDF, das sich nicht lesen lässt (kaputt, verschlüsselt, länger als
zwei Minuten), bleibt, wie es ist, und Belegt sagt es.

## Notizen

Unter **Notizen** schreiben Inhaber und Steuerberatung Anmerkungen zu einem Dokument, etwa „Leistungsdatum fehlt,
beim Lieferanten nachgefragt“. Jede Notiz steht mit Person und Zeitpunkt da; ändern lässt sie sich nicht. Wer sie
geschrieben hat, und der Inhaber, kann sie **zurückziehen**: Sie verschwindet aus der Liste und der Suche, der
Verlauf behält, dass es sie gab und wer sie zurückgezogen hat. Postgres lehnt Ändern und Löschen ab.

Die Suche findet Notizen. Prüfer sehen keine, auch nicht über die Suche: Notizen sind Anmerkungen, keine Unterlage
nach § 147 AO. Mit der Löschung des Dokuments gehen die Notizen mit. Das Audit-Log hält jede Notiz ohne ihren Text
fest, nur mit dessen SHA-256; so lässt sich später zeigen, was stand, ohne dass der Text das Dokument überlebt.
Programme lesen Notizen mit einem Token mit dem Recht lesen und schreiben sie mit schreiben, auch über MCP.

## Ähnliche Dokumente

Auf der Seite eines Dokuments stehen unter **Ähnliche Dokumente** bis zu fünf andere, die ihm im Text am meisten
gleichen, etwa die Stromrechnungen der anderen Monate. Belegt nimmt dafür aus dem Volltext des Dokuments (Dateiname,
Einordnung, Mail, gelesener Text, Tags) die Wörter, die darin oft und im übrigen Archiv selten vorkommen, und sucht
nach Dokumenten mit möglichst vielen davon. Gelöschte erscheinen nicht, Prüfer und Mitarbeiter sehen nur Dokumente ihres Zeitraums oder Sichtbereichs.
Notizen zählen nicht mit. Hat ein Dokument keinen Text, der anderswo vorkommt, bleibt der Bereich weg.
