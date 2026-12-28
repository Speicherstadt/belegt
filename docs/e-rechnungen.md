---
title: "E-Rechnungen und Texterkennung im Archiv"
description: >-
  XRechnung, ZUGFeRD und Factur-X beim Eingang lesen und mit dem KoSIT-Validator prüfen; Text aus Scans und Office-Dateien durchsuchbar machen.
---

# E-Rechnungen und Text

Der Worker liest nach dem Eingang den Text für die Suche und die Kopfdaten von E-Rechnungen. Du musst dafür nichts tun.

## E-Rechnungen { #text-und-e-rechnungen }

Erkannt werden E-Rechnungen nach EN 16931: XRechnung (UBL oder CII) oder in ein PDF eingebettet (ZUGFeRD, Factur-X).

- **Auf der Seite des Dokuments:** Nummer, Datum, Verkäufer, Käufer und Gesamtbetrag (BT-1, BT-2, BT-27, BT-44, BT-112).
- **Beim Einordnen:** „Übernehmen“ setzt Datum, „Rechnung <Nummer>“ als Titel und den Verkäufer. Die Art kommt aus einer passenden [Regel](einordnen.md#regeln), sonst „Buchungsbeleg“.

## Gültigkeit prüfen

Mit dem [Prüfdienst](dienste.md#erechnung-pruefen) prüft der Worker jede E-Rechnung mit dem Validator der KoSIT gegen
XRechnung oder EN 16931. Ohne den Dienst prüft Belegt nichts.

- **Ergebnis:** „Gültig“ oder „Ungültig“ mit den ersten Fehlern und Warnungen (Regel und Text).
- **Filter:** „E-Rechnung ungültig“ im Archiv sammelt die abgelehnten.
- **Löschen:** Das Ergebnis geht mit der bestätigten Löschung.

## Text aus Scans

Bilder (JPEG, PNG, WebP) und PDFs ohne Textebene gehen durch die Texterkennung (Tesseract, Deutsch und Englisch). Die
Seite des Dokuments sagt dann „aus der Texterkennung“, und es gibt ein
[durchsuchbares PDF](dokument.md#durchsuchbares-pdf).

- **Nicht lesbar:** HEIC.
- **Seiten:** Von einem PDF liest sie [die ersten 50](dokument.md#lange-scans).
- **Zu groß:** Eine Seite über 50 Millionen Bildpunkte bei 300 dpi (etwa größer als A1) lehnt sie vor dem Rastern ab.

## Text aus Office- und Textdateien

- **Office und OpenDocument** (`.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`): Absätze, Kopf- und Fußzeilen, Zellen, Folien und Notizen.
- **Textdateien** (`.txt`, `.csv`, `.md`, UTF-8): der ganze Inhalt.
- **Alte Formate** (`.doc`, `.xls`, `.ppt`, `.rtf`): nur mit der [Ansicht](#ansicht-von-office-dateien).

Den Typ erkennt Belegt am Inhalt, nicht an der Endung. Früher unbekannte Dateien liest der Worker nach.

## Ansicht von Office-Dateien

PDFs zeigt Belegt als Seitenbilder ([Vorschau](dokument.md#vorschau)), Bilder der Browser selbst. Für Word, Excel,
PowerPoint, OpenDocument und RTF erzeugt der Worker mit `VORSCHAU_URL` eine
[Ansicht als PDF](dienste.md#ansicht-für-office-dateien).

- **Abgeleitet:** Die Ansicht ist so gekennzeichnet. Maßgeblich bleibt das Original; „Original herunterladen“ liefert es unverändert.
- **Löschen:** Die Ansicht geht mit der Löschung mit.
- **Ohne Dienst** lassen sich diese Dateien nur herunterladen.
