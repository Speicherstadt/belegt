---
title: "Mails für Mitarbeiter freigeben, BCC schützen"
description: >-
  Mitarbeiter nur ihre eigenen Mails sehen lassen und Blindkopien sowie ganze Mailarchive schützen: Regeln und Grenzen der Sichtbarkeit in Belegt.
---

# Mails und Mitarbeiter

Mitarbeiter sehen Mails über ihre Mailadresse. Blindkopien und ganze Postfachdateien sind besonders geschützt.

## Eigene Mails freigeben { #eigene-mails }

1. Öffne **Zugänge** und beim Mitarbeiter **Sichtbereich ändern**.
2. Trag unter **Eigene Mails** bis zu 50 Adressen ein, auch gemeinsame wie `info@example.org`.
3. Schalte **Nur diese Mails zeigen** ein, wenn er nur seine Mails sehen soll.

Er sieht Mails, in denen eine davon als Absender, „An“ oder „Cc“ steht, samt Anhängen. Die Adresse seines Kontos schlägt
Belegt vor; sie gilt erst, wenn du sie übernimmst. Nur der Inhaber ändert Adressen, jede Änderung steht im Protokoll.

!!! warning "Absender lassen sich fälschen"
    Belegt vergleicht die Kopfzeilen. Kommt eine Mail von außen mit der Adresse des Mitarbeiters als Absender, sieht er
    sie wie eine eigene.

### Zusätzlich oder nur

Ohne den Schalter kommen die Mails zum übrigen Sichtbereich dazu. Ein leerer Sichtbereich zeigt aber schon alle
Dokumente. Mit dem Schalter sieht er außer seinen Mails nur, was er selbst hochlädt, bis es Tag, Typ oder Korrespondent
bekommt, und nur die Tags, Typen und Korrespondenten an seinen Dokumenten.

### Regeln im Einzelnen

- **Ausgeschlossene Tags gehen vor:** Trägt die Mail oder ein Anhang einen davon, sieht er sie nicht, auch nicht die übrigen Anhänge.
- **Gemeinsame Anhänge:** Hängt eine Datei auch an einer fremden Mail, sieht er die Datei, nicht die fremde Mail.
- **Weiterleitung als Anhang:** Ist eine archivierte Mail an eine eigene angehängt, sieht er auch sie.
- **Eine Datei, ein Stand:** Er sieht an ihr auch fremde Notizen, Tags und Verlauf und ordnet sie mit „bearbeiten“ für alle.
- **Ganze Adresse:** Groß- und Kleinschreibung zählt nicht, Teile oder `*` gehen nicht.
- **BCC zählt nicht:** Wer nur im [Umschlag](smtp-journal.md#umschlag) steht, sieht die Mail nicht. Ohne erfasstes „Cc“ zählen nur Absender und „An“.

## Blindkopien im Original { #blindkopien }

Eine Mail aus „Gesendet“ kann eine Zeile `Bcc` im Kopf haben. Wer bekommt die Datei?

| Wer | Original herunterladen |
| --- | --- |
| Inhaber, Steuerberatung, Prüfer | ja |
| Mitarbeiter | nur, wenn die Mail von seiner eingetragenen Adresse kommt, sonst `403` mit Hinweis |
| API-Token | nie |
| Links, „Öffnen mit …“, [Workflows](workflows.md#original-an-adresse-senden) | nie, auch nicht für den Inhaber |

Im ZIP steht die Datei in `nicht-enthalten.txt`. Legt der Inhaber sie in ein Postfach zurück, muss er das
[eigens bestätigen](mail-aktionen.md#zuruecklegen), denn dort sieht, wer das Postfach liest, die Blindkopien.

### Wie Belegt die Zeile erkennt

- **Bei jedem Zugriff** aus dem Original, also auch für schon archivierte Mails.
- **Leer zählt nicht:** eine Zeile ohne Namen oder `undisclosed-recipients:;`. `Resent-Bcc` zählt wie `Bcc`; dort ist Absender, wer weitergeschickt hat.
- **Gilt auch** für angehängte Mails, die äußere Mail und als Datei hochgeladene `.eml`.
- **Unsicher lesbar:** wie eine mit Blindkopien, etwa bei Leerzeile vor dem Kopf oder Kopf über 1 MiB. Eine Textdatei, die zufällig mit `From:` und `To:` beginnt, bleibt frei.

??? note "Was in Anzeige und Suche fehlt"
    Text für Anzeige, Suche, Ausschnitt, Vorschläge, Workflows, API und MCP enthält die Zeilen nicht, auch nicht für den
    Inhaber und auch nicht aus direkt im Text weitergeleiteten Mails.

    - **Alte HTML-Mails:** Die Adresse kann noch im Text stehen, weil die Zeilen fehlen.
    - **Von Hand geschriebene „Bcc: …“-Zeilen** können fehlen: in hochgeladenen `.eml` jede am Zeilenanfang, sonst nur zwischen zwei langen Strichlinien wie in Weiterleitungen. Im Original stehen sie.
    - **Nicht geprüft:** Dateien, die Belegt nicht als Mail liest: `.msg` und Archive wie ZIP oder MBOX.

## Ganze Mailarchive { #mailarchive }

Eine PST-, OST- oder MBOX-Datei im Archiv enthält Mails vieler Personen und Jahre. Sie und Mails, an denen sie hängt, sehen
nur Zugänge ohne Einschränkung: Inhaber, Steuerberatung und API-Tokens.

- **Nicht:** Prüfer mit Zeitraum und Mitarbeiter, deren Sichtbereich etwas ausschließt.
- **Einzelne Mails daraus** sieht jeder nach seiner Sicht, sobald der Inhaber sie [importiert](eingang.md#mails) hat.
- **Ganze Datei nötig?** Der Inhaber gibt sie heraus.
- **Upload** durch solche Mitarbeiter lehnt Belegt ab und sagt es.

!!! warning "Andere Container schließt du per Tag aus"
    Belegt erkennt Mailarchive am Inhalt und an der Endung (`.pst`, `.ost`, `.mbox`), auch am Anhangsnamen; bei länger
    archivierten Dateien nur am Namen. In ein ZIP oder eine als Datei angehängte `.eml` schaut es nicht.
