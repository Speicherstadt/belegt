---
title: "Betriebsprüfung: Z1, Z3 und Hash-Kette"
description: >-
  Hash-Kette, Siegel und Dateien prüfen, Befunde lesen, Prüferzugang (Z1) einrichten, Datenträger (Z3) exportieren und Zeitstempel nach RFC 3161.
---

# Prüfung

Hier prüfst du, dass nichts verändert wurde, und gibst der Betriebsprüfung Zugriff.

## Archiv prüfen

1. Öffne **Prüfung**. Belegt prüft Hash-Kette, Kopf und Siegel.
2. Mit **„Auch alle Dateien prüfen“** liest es zusätzlich jedes Original und vergleicht den Hash.
3. Notiere den **Prüfwert** (Kopf der Hash-Kette): Damit zeigst du später, dass bis dahin nichts verändert wurde.
4. **„Drucken oder als PDF sichern“** gibt den Bericht ohne Navigation aus.

Der Bericht nennt Zeitpunkt, Ergebnis, wie viele Dokumente, Siegel und Einträge geprüft wurden, und den Prüfwert.

### Was die Meldungen bedeuten

| Meldung | Bedeutung | Was tun |
| --- | --- | --- |
| Befund der Art `abgleich` | eine Zeile weicht von ihrem versiegelten Dokument ab | Kette und Zugriff auf die Datenbank untersuchen |
| Mailtext verändert oder fehlt | Prüfsumme des Texts passt nicht, ohne bestätigte Löschung | wie oben |
| Datei ohne Dokument | liegt seit über einem Tag im Speicher, kein Befund | entfernen nur, wenn du sicher bist |

??? note "Dateien ohne Dokument"
    Sie entstehen etwa nach abgebrochener Aufnahme oder wenn bei einer Löschung eine ältere Version vor dem Entfernen
    endete. Belegt löscht sie nicht selbst. Entfernen: unter dem genannten Namen aus `DOCUMENTS_DIR` oder dem Bucket (bei
    S3 braucht der Zugang das Recht, den Bucket aufzulisten).

??? note "Wie die Siegel funktionieren"
    - **Siegel:** Die Datenbank legt den Inhalt der Zeile als Text in fester Form mit Formatversion ab; danach ist er unveränderlich.
    - **Prüfung:** rechnet jedes Siegel aus seinem Dokument nach und gleicht die Tabellen ab.
    - **Mailtext:** Nur seine Prüfsumme ist versiegelt.
    - **Ältere Siegel** (vor Migration `0060_siegel_dokumente`) behalten ihren Hash, ihr Text steht als Format 0 daneben.

### Datenbankzugriff und Sicherung

Inhaber und Steuerberatung sehen auf der Seite auch:

- **Datenbankzugriff:** ob die App mit [eingeschränkter Rolle](absicherung.md#getrennte-datenbankrollen) arbeitet, sonst eine Warnung mit Grund, und die wirksamen Rechte je Tabelle.
- **Sicherung:** letztes Backup, letzter bestandener [Test-Restore](sicherung.md#test-restore) und Fehler.

??? note "Große Archive"
    50.000 Dokumente mit 540.000 Audit-Einträgen: etwa 20 Sekunden, ebenso die Verfahrensdokumentation. Es läuft immer nur
    eine Prüfung; wer währenddessen anfordert, bekommt das Ergebnis der nächsten, nie eine ältere. Ein Proxy muss so lange
    warten ([Große Archive](stoerungen.md#grosse-archive)).

## Tägliche Prüfung { #taegliche-pruefung }

Der Worker prüft Hash-Kette, Kopf, Siegel und Abgleich einmal am Tag. Die Startseite zeigt diesen Lauf, statt die Kette
bei jedem Aufruf zu lesen; ist er älter als zwei Tage, weist sie darauf hin.

- **Jetzt prüfen** (nur der Inhaber) startet sofort; es läuft höchstens ein Lauf.
- **Befunde** lösen die [Benachrichtigung](benachrichtigungen.md) „Kette“ aus.
- **Gespeichert:** Zeitpunkt, Ergebnis, Befunde, Zahl der Einträge in `kettenpruefungen` (nur ergänzen, mit Audit-Log).
- **Seite „Prüfung“** rechnet bei jedem Aufruf neu.

Ein Abzeichen auf der Startseite und im Kopf jedes Dokuments zeigt den Stand; ein Klick führt zur Prüfung.

| Farbe | Bedeutung |
| --- | --- |
| grün mit Haken | letzter Lauf höchstens zwei Tage alt, keine Befunde |
| gelb | noch kein Lauf, oder er ist älter |
| rot | mit der Zahl der Befunde |

Mitarbeiter sehen es nicht.

## Nachweis über ein Original { #nachweis }

**Nachweis (PDF)** auf der Seite eines Dokuments fasst zusammen, was Belegt über das Original belegen kann. Gedacht für
Streit mit Versicherung, Vermieter oder Finanzamt.

- **Angaben:** Dateiname, Archivnummer, Eingang mit Nummer im Audit-Log, SHA-256 und Siegel.
- **Zeitstempel:** der erste nach dem Eingang; er geht über den Kopf der Kette und zeigt, dass das Original spätestens dann so vorlag.
- **Dazu:** letzte Prüfung der Kette, Verlauf; nach einer Löschung wer sie wann beantragt und bestätigt hat, mit Audit-Nummern.
- **Beweis:** Gleicht der SHA-256 einer Datei dem im Nachweis, ist es dasselbe Original.
- **Für Programme:** `GET /api/dokumente/:id/nachweis`.

## Prüferzugang (Z1)

1. Öffne **[Zugänge](zugaenge.md)**.
2. Lade den Prüfer mit dem Zeitraum ein, etwa aus der Prüfungsanordnung.

Der Prüfer liest nur: Eingang, Archiv und Prüfung, und nur Dokumente, deren Tag (Entstanden, sonst Eingang) im Zeitraum
liegt. Den Zeitraum ändern geht nicht; lade neu ein und entziehe den alten Zugang.

- **Mail und Anhänge** nur gemeinsam ([wie bei Mitarbeitern](zugaenge.md#mitarbeiter)).
- **Listen:** Tags, Typen und Korrespondenten nur, soweit an diesen Dokumenten.
- **Nicht sichtbar:** Fristen, Sperren, Löschungen, Regeln, Postfächer, Notizen.
- **SMTP-Journal:** Er sieht auch [Umschlag-Empfänger](smtp-journal.md#umschlag) samt BCC.
- **Z3-Export** schneidet Belegt auf den Zeitraum zu; im Protokoll nur Einträge zu diesen Dokumenten.

??? note "Was mit ganzen Mails und Archiven passiert"
    Eine Mail im Zeitraum geht vollständig als Original mit allen Anhängen in den Export, auch wenn ein Anhang einem anderen
    Tag zugeordnet ist: Sie ist ein Geschäftsbrief. [Ganze Mailarchive](mitarbeiter-mails.md#mailarchive) (PST, OST, MBOX)
    und Mails damit gehen nicht mit: Sie stehen in `dokumente.csv` ohne Pfad und mit Archivnummer in `nicht-enthalten.txt`.

## Datenträger für die Betriebsprüfung (Z3)

Für die Datenträgerüberlassung (GoBD Rz. 167):

1. Wähle unter **Prüfung** den Zeitraum.
2. Lade das ZIP herunter.

Ein Dokument gehört zum Zeitraum nach dem Tag seiner Einordnung, sonst des Eingangs. Gelöschte fehlen, ihr
Löschnachweis steht im Protokoll. Steuerberatung und Prüfer dürfen exportieren, Mitarbeiter nicht.

### Dateien im ZIP

| Datei | Inhalt |
| --- | --- |
| `dokumente/<ID>/<Dateiname>` | Originale, Byte für Byte; abgeleitete Fassungen nicht |
| `dokumente.csv` | je Dokument Typ, Größe, SHA-256, Eingang, Einordnung, Frist, Ordnung |
| `mails.csv` | Kopf der Mails; Cc „unbekannt“ bei früher archivierten |
| `zustellungen.csv` | je [Zustellung](smtp-journal.md#umschlag) und Empfänger, auch BCC |
| `tags.csv`, `felder.csv` | je Dokument und Tag oder Feld eine Zeile |
| `protokoll.csv` | Audit-Einträge zu den Dokumenten, mit Hashes |
| `index.xml` | Beschreibung der Tabellen nach dem Beschreibungsstandard, Typ je Spalte |
| `pruefwert.txt` | Nummer und Hash des letzten Audit-Eintrags beim Export |
| `nicht-enthalten.txt` | nur beim Prüfer und nur, wenn etwas fehlt: Archivnummer und Grund |
| `pruefsummen.sha256` | SHA-256 jeder Datei, prüfbar mit `sha256sum -c pruefsummen.sha256` |

??? note "Spalten im Einzelnen"
    - **`dokumente.csv`:** auch Quelle, Pfad im ZIP, Archivnummer, Dokumenttyp, Tags und Korrespondent zweimal: versiegelt („Korrespondent“) und heutiger Name („Korrespondent (Liste)“, [Tags und Felder](ordnung.md#korrespondenten)).
    - **`mails.csv`:** Message-ID, Antwort auf, Von, An, Betreff, Gesendet, Cc.
    - **`zustellungen.csv`:** mit Zeitpunkt und Absender des Umschlags; „Herkunft“ sagt, ob aus Umschlag oder [Journalbericht](smtp-journal.md#journalberichte).
    - **`felder.csv`:** Betrag in Euro mit zwei Nachkommastellen; Zahl, Datum, Text, Ja/Nein in eigener Spalte.
    - **`protokoll.csv`:** auch spätere Einträge wie Löschungen, außer beim Prüfer alle im Zeitraum entstandenen. Vom Mailtext nur die Prüfsumme; bei Mails von vor der [Trennung](fristen.md#loeschen) der Text selbst, nach Löschung ein Hinweis. Die Hashes rechnet Belegt nach, aus der CSV allein geht es nicht.
    - **Zurückgelegt:** Das Postfach steht nur im Export des Inhabers, sonst „[nur für den Inhaber]“.

Die Tabellen sind UTF-8 mit BOM, Semikolon und CRLF. Fehlt ein Original oder passt der Hash nicht, bricht der Download
ab; die Prüfung zeigt, welche Datei.

## Zeitstempel (RFC 3161) { #zeitstempel-rfc-3161 }

Mit `TSA_URL` (etwa `https://freetsa.org/tsr` oder ein Vertrauensdiensteanbieter) bestätigt der Dienst einmal am Tag den
Kopf der Hash-Kette, wenn seit dem letzten etwas dazukam.

- **Beweis:** Alle Einträge bis zu dieser Nummer bestanden zu diesem Zeitpunkt so; die Zeitstempel sind versiegelt.
- **Wo:** Der Prüfbericht nennt den neuesten mit Token; der Z3-Export enthält alle (`zeitstempel.csv`, `zeitstempel/<Nr>.tst`).

Unabhängig prüfen, mit dem Hash aus der Liste und dem Zertifikat des Dienstes:

```bash
openssl ts -verify -token_in -in zeitstempel-123.tst -digest <Hash> -CAfile tsa.pem
```
