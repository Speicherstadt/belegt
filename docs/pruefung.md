---
title: "Prüfung, Z1 und Z3"
description: >-
  Prüfung von Hash-Kette, Siegeln und Dateien, Prüfbericht, Prüferzugang mit Zeitraum, Datenträger nach dem Beschreibungsstandard und Zeitstempel.
---

# Prüfung

Unter **Prüfung** prüft Belegt Hash-Kette, Kopf und Siegel; „Auch alle Dateien prüfen“ liest zusätzlich jedes
Original und vergleicht es mit seinem Hash. Dabei nennt der Bericht auch Dateien, die
seit mehr als einem Tag im Speicher liegen und zu keinem Dokument gehören, etwa nach einer abgebrochenen Aufnahme oder
einer Löschung, bei der eine ältere Version vor dem Entfernen endete. Das ist kein Befund, und Belegt löscht sie nicht
von selbst; wer sicher ist, entfernt sie unter dem genannten Namen aus `DOCUMENTS_DIR` oder dem Bucket (bei S3 braucht
der Zugang dafür das Recht, den Bucket aufzulisten). Ein Siegel geht über ein Dokument: den Inhalt der Zeile als Text in fester
Form mit einer Formatversion, den die Datenbank beim Versiegeln ablegt und der danach nicht mehr geändert werden kann.
Die Prüfung rechnet jedes Siegel aus seinem Dokument nach und gleicht die Tabellen damit ab; weicht eine Zeile vom
Dokument ab, steht sie mit der Art `abgleich` in der Liste der Befunde. Vom Text einer Mail ist nur die Prüfsumme versiegelt; ist er verändert oder
ohne bestätigte Löschung verschwunden, ist auch das ein Befund. Siegel, die vor der Umstellung entstanden sind (Migration
`0060_siegel_dokumente`), behalten ihren Hash, ihr Text steht als Format 0 daneben. Darunter steht der Prüfbericht: Zeitpunkt, Ergebnis, wie viele Dokumente, Siegel und
Einträge geprüft wurden, und der Prüfwert, der Kopf der Hash-Kette. Wer ihn notiert, kann später zeigen, dass bis zu
diesem Eintrag nichts verändert wurde. „Drucken oder als PDF sichern“ gibt den Bericht ohne Navigation aus.

Inhaber und Steuerberatung sehen dort auch den **Datenbankzugriff**: ob die App mit einer eigenen, eingeschränkten Rolle
arbeitet ([Getrennte Datenbankrollen](betrieb.md#getrennte-datenbankrollen)), sonst eine Warnung mit dem Grund, und die
wirksamen Rechte je Tabelle, so wie die Datenbank sie meldet. Daneben steht der Stand der
[Sicherung](betrieb.md#sichern): letztes Backup, letzter bestandener Test-Restore und Fehler.

Bei einem großen Archiv dauert die Prüfung länger, bei 50.000 Dokumenten mit 540.000 Einträgen im Audit-Log etwa 20
Sekunden; dasselbe gilt für die Verfahrensdokumentation, die sie mit ausführt. Aus **Prüfung** und Verfahrensdokumentation
läuft immer nur eine zugleich: Wer währenddessen eine anfordert, bekommt das Ergebnis der nächsten, nie das einer
älteren. Ein Reverse Proxy davor muss so lange auf die Antwort warten
([Große Archive](betrieb.md#grosse-archive)).

## Tägliche Prüfung { #taegliche-pruefung }

Der Worker prüft Hash-Kette, Kopf, Siegel und Abgleich einmal am Tag und speichert Zeitpunkt, Ergebnis, Befunde und die
Zahl der Einträge im Audit-Log (Tabelle `kettenpruefungen`, nur ergänzen, mit Audit-Log). Die Startseite zeigt diesen
Lauf, statt bei jedem Aufruf die ganze Kette zu lesen; ist er älter als zwei Tage, weist sie darauf hin. **Jetzt prüfen**
(nur der Inhaber) startet einen Lauf sofort; es läuft immer höchstens einer. Meldet ein Lauf Befunde, kommt die
[Benachrichtigung](betrieb.md#benachrichtigungen) „Kette“. Die Prüfung unter **Prüfung** rechnet wie bisher bei jedem
Aufruf neu.

Den Stand dieses Laufs zeigt ein Abzeichen auf der Startseite und im Kopf jedes Dokuments: **grün mit Haken**, wenn der
letzte Lauf höchstens zwei Tage alt ist und nichts gefunden hat; **gelb**, wenn noch keiner lief oder er älter ist;
**rot** mit der Zahl der Befunde. Ein Klick führt zur Prüfung. Mitarbeiter sehen es nicht, die Prüfung ist nichts für sie.

## Nachweis über ein Original { #nachweis }

**Nachweis (PDF)** auf der Seite eines Dokuments fasst zusammen, was Belegt über dieses Original belegen kann: Dateiname,
Archivnummer, Eingang mit seiner Nummer im Audit-Log, den SHA-256 des Originals, das Siegel der Zeile, den ersten
Zeitstempel nach dem Eingang (er geht über den Kopf der Hash-Kette und zeigt, dass das Original spätestens dann so
vorlag), die letzte Prüfung der Kette und den Verlauf; nach einer Löschung auch, wer sie
wann beantragt und bestätigt hat, mit ihrer Nummer im Audit-Log. Gedacht für Streit mit Versicherung, Vermieter oder Finanzamt:
Wer den SHA-256 einer Datei berechnet und er gleicht dem im Nachweis, hält dasselbe Original in der Hand. Programme
bekommen dasselbe als JSON unter `GET /api/dokumente/:id/nachweis`.

## Prüferzugang (Z1)

Unter **[Zugänge](zugaenge.md)** lädst du einen Prüfer mit einem Zeitraum ein, etwa den Prüfungszeitraum aus der Prüfungsanordnung.
Der Prüfer liest nur: Eingang, Archiv und Prüfung, und von den Dokumenten nur die, deren Tag (Entstanden, sonst
Eingang) im Zeitraum liegt. Mail und Anhänge sieht er nur gemeinsam: die Mail nur, wenn auch jeder Anhang darin liegt
(ihre Datei enthält die Anhänge), und einen Anhang findet die Suche nicht über Absender und Betreff einer Mail außerhalb
(Regel wie bei [Mitarbeitern](zugaenge.md#mitarbeiter)). Von Tags, Dokumenttypen und Korrespondenten sieht
er die, die an diesen Dokumenten vorkommen. Seinen Z3-Export schneidet
Belegt auf diesen Zeitraum zu, im Protokoll stehen nur die Einträge zu diesen Dokumenten. Eine Mail im Zeitraum geht dabei
vollständig als Original mit allen Anhängen in den Export, auch wenn ein Anhang einem anderen Tag zugeordnet ist: Sie ist
ein Geschäftsbrief, und das Original wird unverändert übergeben. Nur [ganze Mailarchive](zugaenge.md#mailarchive) (PST, OST,
MBOX) und Mails, in denen eines steckt, gehen nicht mit: Sie stehen in `dokumente.csv` ohne Pfad und mit Archivnummer in `nicht-enthalten.txt`. Fristen, Sperren, Löschungen,
Regeln, Postfächer und Notizen sieht er nicht. An einer Mail aus dem SMTP-Journal sieht er auch die
[Empfänger des Umschlags](eingang.md#umschlag) samt BCC. Den Zeitraum ändern geht nicht; für einen anderen lädst du neu ein und entziehst den alten Zugang.

## Datenträger für die Betriebsprüfung (Z3)

Für die Datenträgerüberlassung (GoBD Rz. 167) wählst du einen Zeitraum und lädst ein ZIP herunter. Ein Dokument
gehört zum Zeitraum, wenn der Tag seiner Einordnung („Entstanden“) darin liegt, sonst der Tag des Eingangs. Gelöschte
Dokumente fehlen, ihr Löschnachweis steht im Protokoll. Steuerberatung und Prüfer dürfen ebenfalls exportieren, Mitarbeiter nicht.

| Datei | Inhalt |
| --- | --- |
| `dokumente/<ID>/<Dateiname>` | die Originale, Byte für Byte; abgeleitete Fassungen (Ansicht, durchsuchbares PDF, Vorschaubild) nicht, sie sind keine Unterlagen |
| `dokumente.csv` | je Dokument Typ, Größe, SHA-256, Eingang, Quelle, Einordnung, Frist, Pfad im ZIP, Archivnummer, Dokumenttyp, Tags und Korrespondent zweimal: „Korrespondent“ wie in der versiegelten Einordnung festgehalten, „Korrespondent (Liste)“ mit dem heutigen Namen ([Tags und Felder](ordnung.md#korrespondenten)) |
| `mails.csv` | Kopf der Mails (Message-ID, Antwort auf, Von, An, Betreff, Gesendet, Cc); Cc „unbekannt“ heißt: archiviert, bevor Belegt es gespeichert hat |
| `zustellungen.csv` | je Zustellung über das [SMTP-Journal](eingang.md#umschlag) und Empfänger eine Zeile, mit Zeitpunkt und Absender des Umschlags; auch Empfänger in BCC. „Herkunft“ sagt, ob die Angaben aus dem SMTP-Umschlag oder einem [Journalbericht](eingang.md#journalberichte) sind |
| `tags.csv` | je Dokument und Tag eine Zeile ([Tags und Felder](ordnung.md)) |
| `felder.csv` | je Dokument und eigenem Feld eine Zeile; Betrag in Euro mit zwei Nachkommastellen, Zahl, Datum, Text oder Ja/Nein in eigener Spalte |
| `protokoll.csv` | Einträge des Audit-Logs zu den Dokumenten des Zeitraums, auch spätere wie ihre Löschung, und (außer für Prüfer) alle, die im Zeitraum entstanden, je mit dem Hash des Vorgängers und dem eigenen. Vom Text einer Mail steht dort die Prüfsumme; bei Mails von vor der [Trennung](fristen.md#loeschen) der Text selbst, nach der Löschung ein Hinweis. Die Hashes der Einträge rechnet Belegt nach, aus der CSV allein geht das nicht. In welches Postfach eine Mail [zurückging](eingang.md#zuruecklegen), steht nur im Export des Inhabers; sonst steht dort „[nur für den Inhaber]“ |
| `index.xml` | Beschreibung der Tabellen nach dem Beschreibungsstandard, mit dem Typ jeder Spalte |
| `pruefwert.txt` | Nummer und Hash des letzten Eintrags im Audit-Log beim Export |
| `nicht-enthalten.txt` | nur im Export eines Prüfers und nur, wenn etwas fehlt: je [ganzem Mailarchiv](zugaenge.md#mailarchive) die Archivnummer und der Grund |
| `pruefsummen.sha256` | SHA-256 jeder Datei im ZIP, prüfbar mit `sha256sum -c pruefsummen.sha256` |

Die Tabellen sind UTF-8 mit BOM, Semikolon als Trenner und CRLF als Zeilenende. Fehlt ein Original oder passt es
nicht mehr zu seinem Hash, bricht der Download ab; die Prüfung zeigt dann, welche Datei es ist.

## Zeitstempel (RFC 3161)

Mit `TSA_URL` (etwa `https://freetsa.org/tsr` oder der Dienst eines Vertrauensdiensteanbieters) lässt der Worker
einmal am Tag den Kopf der Hash-Kette von diesem Zeitstempeldienst bestätigen, wenn seit dem letzten etwas dazukam.
Das Token belegt, dass alle Einträge bis zu dieser Nummer zu diesem Zeitpunkt so bestanden; die Zeitstempel sind
versiegelt. Der Prüfbericht nennt den neuesten mit dem Token zum Herunterladen, der Z3-Export enthält alle
(`zeitstempel.csv`, `zeitstempel/<Nr>.tst`). Prüfen lässt sich ein Token unabhängig von Belegt, mit dem Hash aus der
Liste und dem Zertifikat des Dienstes:

```bash
openssl ts -verify -token_in -in zeitstempel-123.tst -digest <Hash> -CAfile tsa.pem
```
