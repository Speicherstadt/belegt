---
title: "Postfach aufräumen und Mails zurücklegen"
description: >-
  Nach dem Archivieren Mails im Postfach markieren, verschieben oder löschen – und eine archivierte Mail wieder in ein Postfach zurücklegen, wenn du sie brauchst.
---

# Aktionen im Postfach

Belegt liest Postfächer nur, solange du nichts anderes einstellst. Zwei Dinge kann es zusätzlich: nach dem Archivieren
aufräumen und eine Mail zurücklegen.

## Nach dem Abholen { #nach-dem-abholen }

1. Unter **Quellen** beim Postfach **„Aktion ändern“** wählen. Das darf nur der Inhaber.
2. Aktion wählen (Tabelle). Zum Verschieben wählst du einen Ordner des Postfachs, angezeigt mit vollem Pfad. Einen, den es nicht gibt, nimmt Belegt nicht an.
3. **Löschen** musst du ausdrücklich bestätigen; wer und wann steht am Postfach und in der [Verfahrensdokumentation](verfahrensdoku.md).

| Aktion | Wirkung |
| --- | --- |
| keine | Vorgabe |
| als gelesen markieren | |
| markieren | Flagge, in Gmail ein Stern |
| verschieben | in einen Ordner |
| löschen | frühestens nach der Wartezeit |

Das geht überall außer bei [Firmenpostfächern aus Google Workspace](firmenpostfaecher.md#firmenpostfaecher-google). Bei
JMAP gilt die Wahl dem Ordner selbst, auch wenn es den Namen mehrfach gibt.

### Wann eine Aktion läuft

Sie läuft im Worker nach dem Abruf, nur für Mails, die nachweislich im Archiv liegen, auch von früher.

- **Geprüft vorher:** Die Aufnahme ist festgeschrieben, die Mail nicht gelöscht, und der SHA-256 des gelesenen Originals stimmt. Sonst bleibt die Mail unberührt.
- **Alle Ordner:** gilt in jedem abgerufenen Ordner, auch künftigen, außer im Zielordner.
- **Einmal je Mail:** Ist sie weg oder der Ordner neu nummeriert (UIDVALIDITY), entfällt die Aktion; der nächste Abruf ordnet neu zu.
- **Fehler** (Zielordner fehlt, Verbindung bricht ab): höchstens fünf Versuche, nach 15, 30, 60 und 120 Minuten.
- **Ändern:** Schaltest du ab, endet der Durchgang vor der nächsten Mail und Offenes entfällt. Änderst du, gilt für den Rest die neue Einstellung.
- **Protokoll:** unter **Protokoll der Aktionen** am Postfach (unveränderbar) und im Audit-Log.
- **Zurückgelegtes** und der Ordner „Aus dem Archiv“ bekommen keine Aktion.

## Löschen im Postfach

!!! warning "Erst sichern, dann löschen"
    Gelöscht wird frühestens nach einer Wartezeit ab der Archivierung (Vorgabe 24 Stunden, 1 bis 2160). Wähle sie länger
    als den Abstand zwischen zwei [Sicherungen](sicherung.md).

!!! warning "Auch alte Mails sind betroffen"
    Beim ersten Abruf, nach neuer Nummerierung (UIDVALIDITY) oder wenn JMAP keine Änderungen mehr liefert, holt Belegt
    alle Mails erneut. Nach der Wartezeit löscht es jede, die im Archiv liegt, auch lange vor dem Einstellen archivierte.

- **Byte für Byte:** Gelöscht wird nur, was im Postfach dem Original im Archiv gleicht.
- **Object Lock:** Mit [S3](s3.md) kannst du verlangen, dass die Datei bis Fristende gesperrt ist. Das ist sie erst nach dem Einordnen.
- **Papierkorb:** Verschieben dorthin (`\Trash`, Rolle `trash`, „Papierkorb“, „Trash“, „Gelöschte Elemente“) ist Löschen mit Verzögerung; es gilt dasselbe.
- **JMAP:** Eine Mail, die auch in anderen Ordnern liegt, verschwindet nur aus dem abgeholten.
- **Gmail** behandelt Löschen über IMAP nach seinen Einstellungen, oft nur Archivieren.
- **Ohne UIDPLUS** löscht Belegt bei IMAP nicht und verschiebt nur mit MOVE, sonst träfe es auch andere als gelöscht markierte Mails. Das Protokoll nennt den Fehler.

## Mail ins Postfach zurücklegen { #zuruecklegen }

Ist eine Mail im Postfach gelöscht, legt der Inhaber sie zurück:

1. Öffne die Mail im Archiv.
2. Wähle **Ins Postfach zurücklegen** und ein eingerichtetes, aktives Postfach.
3. Bestätige den Ordner; vorgegeben ist „Aus dem Archiv“, den Belegt bei Bedarf anlegt.

Belegt verschickt dabei nichts. Das geht auch bei Microsoft 365 (samt Firmenpostfächern) und Google. Mitarbeiter,
Steuerberatung und API-Tokens können es nicht; Postfächer nur zum Lesen fehlen in der Auswahl.

### Was ankommt

Das Original, Byte für Byte, als gelesen und mit dem Datum der Mail. Vorher prüft Belegt den SHA-256; fehlt das Original
oder passt er nicht, geht nichts ins Postfach.

- **Journalbericht:** Nur die enthaltene Mail kommt zurück, denn der [Bericht](smtp-journal.md#journalberichte) nennt Blindkopien.
- **PST:** Mails aus einer PST sind aus Feldern nachgebaut und kommen so zurück.
- **Blindkopien:** Nennt das Original welche (Zeile `Bcc`) oder ist es nicht sicher lesbar, legt Belegt es erst nach deiner Bestätigung ab, unverändert. Wer das Postfach liest, kann die Blindkopien dann sehen. Die Bestätigung steht im Audit-Log.
- **Umgeschrieben:** Exchange speichert in eigenem Format; Belegt liest zurück und sagt es, wenn es das sicher weiß.
- **JMAP:** Liegt die Mail schon in einem anderen Ordner, kommt sie zusätzlich; aus Papierkorb oder Spam holt Belegt sie heraus.

### Keine doppelten Mails

Liegt die Mail mit gleichem Inhalt schon im Ordner, legt Belegt keine zweite ab, auch nach abgebrochenem Versuch.

- **Verglichen** werden Message-ID, Absender, Empfänger, Reply-To, Betreff, Datum, Text, HTML und Anhänge. Eine andere Mail mit derselben Message-ID zählt nicht.
- **Stark umgeschrieben** (mehr als Kopfzeilen, Umbrüche, Zeichensatz): Belegt erkennt seine Kopie nicht; ein weiterer Klick legt noch eine ab.
- **Belegt dabei beendet:** Der nächste Versuch geht nach fünf Minuten.
- **Abruf:** Er erkennt eine zurückgelegte Mail an den Rohdaten wieder, in jedem Ordner, auch in der zurückgelesenen Fassung.
- **Im Zweifel doppelt:** wenn der Server umschreibt und gerade ein Abruf läuft, Belegt abstürzt oder der Server den Ort nicht nennt.

!!! warning "Sicher vor Aktionen, mit einer Grenze"
    - **Gesperrte Ziele:** Ordner, aus denen Belegt löscht oder verschiebt, und Papierkörbe. Bei „alle Ordner“ alle außer „Aus dem Archiv“ ganz oben, groß oder klein geschrieben.
    - **„Aus dem Archiv“:** Was dort liegt, wird archiviert, bekommt aber nie eine Aktion, auch von Hand Hineingelegtes.
    - **Später verschoben:** Stellst du die Aktion erst später ein oder schiebst die Mail in den Posteingang, bekommt sie keine mehr, auch keine schon vorgemerkte (im Protokoll „entfallen“).
    - **Vom Server verändert:** Belegt erkennt sie an Message-ID oder am Datum mit Betreff oder Absender. Fehlen Datum und Message-ID, zählen Betreff und Absender zusammen.

    **Grenze:** Passt keine Regel mehr (etwa Message-ID und Datum geändert), ist sie außerhalb von „Aus dem Archiv“ eine
    neue Mail: Belegt archiviert sie, und die Aktion greift. Umgekehrt kann eine andere Mail mit gleichen Angaben liegen
    bleiben. Willst du sie loswerden, lösche sie im Postfach selbst.

### Protokoll

Person, Mail, Postfach, Ordner, Zeit und Ergebnis stehen im Audit-Log, auch wenn der Mailserver ablehnt. Der Verlauf der Mail nennt jedes Ablegen.

- **Kein Eintrag,** wenn schon die Verbindung scheitert oder der Ordner gesperrt ist; dann ging nichts ins Postfach.
- **Wessen Postfach** sieht nur der Inhaber; Verlauf, Nachweis und [Z3-Export](pruefung.md) verschweigen es anderen Zugängen und Tokens.
- **[Zugriffsprotokoll](zugriffsprotokoll.md):** Ist es an, steht dort ein Zugriff ohne Postfach. Lässt er sich nicht eintragen, geht nichts ins Postfach.

Lehnt der Mailserver ab, nennt Belegt den Grund, etwa ein volles Postfach. Die Rechte aus den
[Anleitungen](postfaecher.md#microsoft-365-und-google) reichen.
