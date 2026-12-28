---
title: "Eingang abarbeiten: einordnen und Vorschläge"
description: >-
  Dokumente im Eingang schnell einordnen: Startseite, Tastatur-Schnellmodus, Vorschläge aus Regeln, E-Rechnung und eigenem Sprachmodell, Archivnummer.
---

# Eingang einordnen

Im Eingang legst du für jedes Dokument die Art fest; sie bestimmt die [Frist](fristen.md). Der Eingang liegt unter
`/eingang`.

## Schnell einordnen

1. Öffne im Eingang **„Schnell einordnen“**. Du siehst das erste Dokument.
2. Wähle die Art mit den Tasten 1 bis 7 (in der Reihenfolge der Auswahl).
3. Drück Enter: Das Dokument ist eingeordnet, das nächste öffnet sich.

- **Blättern:** mit ← und →. Nach dem letzten Dokument geht es zurück in den Eingang.
- **Tippen:** Titel und Korrespondent lassen sich weiter eingeben. In eigenen Feldern, der Tagsuche und auf Karten ordnet Enter nichts ein.
- **Schutz:** Ein zweites Enter während des Speicherns und ein gehaltenes Enter tun nichts, damit nichts ungesehen eingeordnet wird.

## Vorschläge

Auf der Seite eines Dokuments im Eingang stehen Vorschläge in dieser Reihenfolge. Jeder hat sein eigenes
„Übernehmen“; keiner ordnet von selbst ein.

1. **[Regel](#regeln):** Art, Tags und Felder nach Absender, Domain, Betreff und Anhang.
2. **[Zuordnungsregel](ordnung.md#zuordnungsregeln)** an Korrespondenten, Dokumenttypen und Tags.
3. **[Gelernt](ordnung.md#gelernte-vorschläge)** aus den eigenen Einordnungen, ohne was 1 und 2 schon vorschlagen.
4. **[E-Rechnung](e-rechnungen.md)** und Import aus Paperless-ngx: Datum, Titel und Korrespondent.
5. **[Sprachmodell](#vorschläge-eines-sprachmodells)**, wenn eingerichtet.

## Regeln für neue Dokumente { #regeln }

Regeln (Seite **Workflows**) schlagen eine Art vor, etwa „Mails von `telekom.de` mit PDF sind Belege“.

- **Bedingungen:** Absender, Domain (auch Subdomains), ein Teil des Betreffs und der Typ eines Anhangs. Alle müssen zutreffen; die erste passende Regel gewinnt.
- **Ohne Bedingung** trifft eine Regel nichts. Für einen Anhang gelten die Merkmale seiner Mail.
- **Ordnung:** Zusätzlich oder, mit „Keine Art, nur Tags und Felder“, stattdessen schlägt sie Tags, Korrespondent, Dokumenttyp und Feldwerte vor ([Tags und Felder](ordnung.md)).
- **Gelöschtes** schlägt sie nicht mehr vor.

„Übernehmen“ setzt Tags, Korrespondent, Dokumenttyp und Feldwerte sofort und trägt die Art ins Formular; Frist und
Sperre gelten erst, wenn du einordnest. Was ohne Klick geschehen soll, erledigt ein [Workflow](workflows.md).

## Vorschläge eines Sprachmodells

Mit `KI_URL` und `KI_MODELL` fragt der Worker ein Sprachmodell nach einer Einordnung für jedes Dokument im Eingang.

!!! warning "Nur auf einem eigenen Server"
    Das Modell bekommt Dateiname, Mailkopf und Text des Dokuments. Betreibe es selbst, etwa Ollama im selben Netz (in
    Compose mit `--profile ki`, dann einmal `docker compose exec ollama ollama pull <Modell>`).

- **Vorschlag:** Art, Tag der Entstehung, Titel, Korrespondent und eine kurze Begründung.
- **Listen:** Tags und Dokumenttypen wählt es nur aus vorhandenen, neue legt es nie an. Für den Korrespondenten bekommt es die Namen und nimmt deren Schreibweise.
- **Prüfung:** Belegt nimmt nur bekannte Arten und Tage, die es gibt. Anweisungen im Text eines Dokuments ändern daran nichts.
- **Übernehmen** trägt die Felder nur ins Formular ein.
- **Zeitpunkt:** sobald der Text gelesen ist. Bei `.doc`, `.xls`, `.ppt`, `.rtf` wartet der Worker mit `VORSCHAU_URL` auf die [Ansicht](e-rechnungen.md#ansicht-von-office-dateien), sonst fragt er gleich.
- **Löschen:** Der Vorschlag ist aus dem Inhalt abgeleitet und geht mit der Löschung mit. Die [Verfahrensdokumentation](verfahrensdoku.md) nennt Modell und Server.

## Die Startseite { #startseite }

Ganz oben steht der nächste Schritt: Dokumente einordnen oder das erste hochladen, mit einem Knopf, sonst „Alles
erledigt“. Das sehen der Inhaber und Mitarbeiter mit dem Recht „bearbeiten“. Im leeren Archiv stehen darunter,
eingeklappt, die anderen Wege (Postfach, Paperless-ngx, App); die sieht nur der Inhaber.

![Startseite mit Zahlen zu Eingang, Archiv, Löschanträgen, Sperren und Speicher, Fristen der nächsten 90 Tage, Quellen, Unveränderbarkeit und einer Kachel aus einer gespeicherten Ansicht](assets/screenshot-start.png)

### Was ansteht

- **Zahlen:** im Eingang, im Archiv, in diesem Jahr eingegangen, offene Löschanträge, aktive Sperren mit Dokumenten darunter, Größe der Originale (jede Datei einmal).
- **Diagramme:** Verlauf der letzten zwölf Monate, Anteil eingeordnet, Belegung des Datenträgers.
- **Fristen,** die in 90 Tagen enden, mit dem Tag, ab dem das Dokument löschbar ist.
- **Quellen:** letzter Abruf oder Fehler jedes Postfachs, letztes Dokument aus dem Eingangsordner, letzter Umzug aus Paperless-ngx.
- **Unveränderbarkeit:** Ergebnis der [täglichen Prüfung](pruefung.md#taegliche-pruefung) und der letzte Zeitstempel.

Gelöschte Dokumente zählen nirgends mit.

### Kacheln wählen

Unter „Kacheln wählen“ bestimmst du, welche [gespeicherten Ansichten](suche.md#gespeicherte-ansichten) als Kachel
erscheinen. Jede zeigt die Zahl der Treffer und die ersten fünf Dokumente in der gewählten Sortierung, sonst die neuesten, mit Vorschaubild, Korrespondent, Eingang und
Tags. Die Auswahl gilt für deinen Zugang. Die Seitenleiste zeigt die Trefferzahl neben jeder Ansicht.

### Wer was sieht

| Rolle | Startseite |
| --- | --- |
| Steuerberatung | wie der Inhaber, ohne den nächsten Schritt |
| Prüfer | nur Zahlen seines Zeitraums und die Kette; nichts zu Löschanträgen, Sperren, Quellen, Speicher |
| [Mitarbeiter](zugaenge.md#mitarbeiter) | nur Zahlen seines Sichtbereichs |

## Stand der Verarbeitung

Nach dem Eingang liest der Worker den Text jedes Dokuments, bei Scans mit Texterkennung. Die Glocke neben der Suche
zeigt, wie viele noch warten; bis dahin findet die Volltextsuche sie nur über Name, Tags und Felder. Ist alles gelesen,
laden die Listen von selbst neu. Die Glocke sehen nur Inhaber und Steuerberatung.

## Archivnummer

Jedes Dokument bekommt beim Eingang eine fortlaufende Archivnummer (ASN): 1, 2, 3 … Sie steht in der Liste und auf
seiner Seite, etwa zum Abschreiben auf das Papier.

- **Fest:** Postgres vergibt sie in derselben Transaktion wie das Dokument und versiegelt sie. Ändern, löschen oder neu vergeben geht nicht.
- **Lücken:** Scheitert eine Aufnahme, bleibt ihre Nummer unbenutzt.
- **Ältere Dokumente** haben ihre Nummer nach der Zeit ihres Eingangs bekommen.
