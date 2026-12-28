---
title: "Dokument ansehen, Seiten bearbeiten, Notizen"
description: >-
  Vorschau mit Textsuche, durchsuchbares PDF/A für Scans, Seiten drehen und teilen ohne das Original zu ändern, Notizen und ähnliche Dokumente.
---

# Das Dokument

Jedes Dokument hat eine Seite: links die Vorschau (beim Scrollen stehend), rechts Reiter.

| Reiter | Inhalt |
| --- | --- |
| **Einordnung** | Art, Frist, Tags, Korrespondent, Felder, Mail, E-Rechnung; zugeklappt: Verlängerte Aufbewahrung, Angaben mit ASN, Seiten |
| **Notizen** | Anmerkungen |
| **Weiteres** | Teilen, Weitergaben, Ableitungen, ähnliche Dokumente, Löschung |
| **Verlauf** | Verlauf und [Nachweis](pruefung.md#nachweis) |

Der Reiter steht in der Adresse.

## Durch eine Liste blättern

- **Vor und zurück:** mit ← und → (Knöpfe oder Pfeiltasten, solange du nicht tippst), durch dieselbe Liste.
- **Zurück** führt in die Liste mit ihren Filtern.
- **Aus dem Eingang:** „Einordnen und weiter“ (auch mit Enter in einem Feld) öffnet gleich das nächste; nach dem letzten zurück zum Eingang.
- **Aus dem Archiv:** „Einordnen“ bleibt die Hauptaktion, „Einordnen und weiter“ steht daneben, wenn es ein nächstes gibt.

## Vorschau { #vorschau }

Ein PDF siehst du als **Seitenbilder**, deren Text sich markieren und kopieren lässt. Das gilt auch für die schnelle
Vorschau aus den Kacheln, für [Office-Ansichten](e-rechnungen.md#ansicht-von-office-dateien) und
[durchsuchbare PDFs](#durchsuchbares-pdf). Die Datei bleibt unverändert.

| Aktion | So geht es |
| --- | --- |
| Zu Seite springen | Nummer im Feld „Seite 3 von 12“ eingeben, Enter |
| Blättern | Pfeile; auf dem Handy rollen |
| Zoomen | 50 bis 400 %; Klick auf die Prozentzahl passt auf Breite, „Ganze Seite“ am großen Bildschirm |
| Drehen (Viertelschritte), Drucken | Leiste; wenn sie zu schmal ist, unter „Mehr“ |
| Im Text suchen | Suchfeld (Handy: Lupe), Enter springt zum nächsten Treffer („3 von 12“), Groß/Klein egal |
| Schließen | Escape schließt die Auswahl, in der schnellen Vorschau ein zweites Mal den Dialog |
| Herunterladen | „Original herunterladen“ über der Vorschau, in der Kachelansicht „Herunterladen“ |

### Wenn ein PDF nicht angezeigt wird

Statt der Seiten steht der Grund: mit Passwort geschützt, beschädigt, zu groß (über 64 MiB) oder zu viel Zeit oder
Speicher beim Rastern. Das Original bleibt und lässt sich herunterladen.

??? note "Was auf dem Server passiert"
    Der Server rastert jede Seite und liefert ihren Text mit der Lage jedes Worts; der Browser legt ihn unsichtbar über das
    Bild. Bild und Text laden, wenn die Seite in Sichtweite kommt. Das PDF selbst erreicht den Browser nicht (nur als
    Download). Gelesen wird es in einem eigenen [Arbeitsprozess](absicherung.md#pdfs-lesen) mit Zeit- und Speichergrenze.

## Vorschaubilder

Eingang und Archiv zeigen vor dem Namen ein kleines Bild der ersten Seite. Die Ansicht merkt sich der Browser.

| Ansicht | Zeigt |
| --- | --- |
| Liste | Tabelle mit kleinem Bild |
| Kacheln | große Bilder mit Tags, Korrespondent, Typ; „Öffnen“, „Vorschau“ (PDF, Bilder), „Herunterladen“; Treffer im Namen markiert |
| Kompakt | kleinere Kacheln ohne Knöpfe |

- **Woraus:** kurz nach dem Eingang aus PDFs, JPEG, PNG und [Office-Ansichten](e-rechnungen.md#ansicht-von-office-dateien).
- **Keins** bei Mails, Textdateien, WebP, TIFF und HEIC: dort steht das Kürzel des Formats.
- **Technik:** 300 Pixel breit, höchstens viermal so hoch (längere Seiten schmaler), PNG oder JPEG; geht mit der Löschung mit, maßgeblich bleibt das Original.
- **Seitenzahl** zählt der Worker bei PDF und Office mit; ältere Dokumente haben keine.

## Durchsuchbares PDF { #durchsuchbares-pdf }

Für Scans (JPEG, PNG, WebP, PDF ohne Textebene) erzeugt der Worker nach der
[Texterkennung](e-rechnungen.md#text-aus-scans) ein PDF: jede Seite als Bild, der erkannte Text unsichtbar darüber.

- **Auf der Seite:** diese Fassung mit dem Hinweis „aus dem Original erzeugt“ und „Durchsuchbares PDF herunterladen“ neben „Original herunterladen“.
- **Format:** PDF/A-2b (ISO 19005-2) mit sRGB-Profil, XMP-Metadaten, eingebetteter Schrift (mit veraPDF geprüft).
- **Original:** bleibt unverändert und maßgeblich; nur es steht im [Z3-Export](pruefung.md#datenträger-für-die-betriebsprüfung-z3).
- **Abgeleitet:** nicht versiegelt, geht mit der Löschung mit.

??? note "Wann es keine Fassung gibt"
    - Scans ohne erkannten Text, mit mehr als 50 Seiten oder einer Seite über 50 Millionen Bildpunkte bei 300 dpi (etwas größer als A2).
    - Fassungen über 50 MB. Der Grund steht in der Datenbank; kein neuer Versuch.
    - Rechnet Tesseract länger als zehn Minuten, wird abgebrochen.
    - Gescannte PDFs rastert Belegt mit 300 dpi, so kommt nichts Verbotenes aus dem Original hinein.
    - [Abschalten](dienste.md#texterkennung) mit `ARCHIVFASSUNG=false`.

### Scans über 50 Seiten { #lange-scans }

Die Texterkennung liest nur die ersten 50 Seiten eines gescannten PDFs.

- **Hinweis:** unter **Einordnung › Angaben**, auch zugeklappt: gelesene Seiten; der Rest ist nicht durchsuchbar.
- **Lösung:** Teile den Scan in Stücke bis 50 Seiten ([Seiten bearbeiten](#seiten-bearbeiten)).
- **Ohne Seitenzahl** (Vorschaubild) fehlt auch der Hinweis.
- **Zu große Seite:** Die Texterkennung überspringt sie nicht; das ganze PDF bleibt ohne Text und heißt „nicht lesbar“.

## Seiten bearbeiten { #seiten-bearbeiten }

Die zugeklappte Karte **Seiten** (Reiter Einordnung) zeigt jede Seite als Bild.

- **Drehen** einzelner Seiten, **Entfernen** ausgewählter, **Teilen** nach einer Seite in zwei.
- **Zusammenfügen:** mehrere PDFs in Eingang oder Archiv wählen, „Zusammenfügen“; Reihenfolge nach deinen Klicks, mit Pfeilen änderbar.

Das Original bleibt Byte für Byte. Jede Änderung legt ein **neues Dokument** an (Quelle „abgeleitet“, eigene
Archivnummer), das du wie jedes andere einordnest.

- **Tags und Felder** der Quelle übernimmt es nicht von selbst; „Tags und Felder der Quelle übernehmen“ setzt sie.
- **Sichtbarkeit** richtet sich nach seinen eigenen Werten ([Mitarbeiter](zugaenge.md#mitarbeiter)): Übernimm sie, wenn dieselben Personen es sehen sollen.
- **Ableitungen:** beide Seiten zeigen „Abgeleitet aus …“ und „Daraus abgeleitet …“ mit Operation, Person, Zeit; versiegelt, mit Seiten und Drehungen im Audit-Log.
- **Grenzen:** Nur der Inhaber, nur PDFs. Aus Gelöschtem lässt sich nichts ableiten; eine Ableitung bleibt mit ihrer Quelle verknüpft, auch wenn diese später gelöscht wird. Unlesbare (kaputt, verschlüsselt, über zwei Minuten) bleiben, und Belegt sagt es.

## Notizen { #notizen }

Unter **Notizen** schreiben Inhaber und Steuerberatung Anmerkungen, etwa „Leistungsdatum fehlt, beim Lieferanten
nachgefragt“.

- **Unveränderbar:** Jede Notiz steht mit Person und Zeit da; Postgres lehnt Ändern und Löschen ab.
- **Zurückziehen** (Autor oder Inhaber): verschwindet aus Liste und Suche, der Verlauf behält, wer sie zurückzog.
- **Suche** findet Notizen. Prüfer sehen keine: Notizen sind keine Unterlage nach § 147 AO.
- **Löschung:** Notizen gehen mit dem Dokument. Das Audit-Log hält nur ihren SHA-256 fest, so bleibt nachweisbar, was stand.
- **Programme** lesen und schreiben mit passendem Token, auch über MCP.

## Ähnliche Dokumente

Bis zu fünf Dokumente, die im Text am meisten gleichen, etwa die Stromrechnungen anderer Monate. Dafür nimmt Belegt aus dem Volltext
(Dateiname, Einordnung, Mail, gelesener Text, Tags) Wörter, die hier oft und anderswo selten sind.

- **Ohne** Gelöschte und Notizen; Prüfer und Mitarbeiter sehen nur ihren Zeitraum oder Sichtbereich.
- **Kein Text,** der anderswo vorkommt: Der Bereich bleibt weg.
