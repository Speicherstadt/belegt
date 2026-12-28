---
title: "Dokumente und Mails ins Archiv bringen"
description: >-
  Hochladen, Handyfoto, Scanner-Ordner, Trennblätter, MBOX, EML und Outlook-PST: So kommen Dokumente und Mails unverändert ins Archiv von Belegt.
---

# Dokumente und Mails erfassen

Was ankommt, wird unverändert gesichert und landet im Eingang. Dort [ordnest du es ein](einordnen.md): Die Art
bestimmt die [Frist](fristen.md).

**Häufig gesucht:** [Handy](#unterwegs-mit-dem-handy) · [Scanner-Ordner](#eingangsordner) · [Postfach anbinden](postfaecher.md) · [Outlook-Datei](#outlook-datendateien-pst-ost)

## Der häufigste Weg

1. **Hochladen:** Zieh Dateien auf einer beliebigen Seite ins Fenster. Du brauchst dafür das Recht hochzuladen.
2. **Prüfen:** Unten rechts steht, wie viele aufgenommen sind und wie viele schon im Archiv lagen.
3. **Weiter:** „Zum Eingang“ führt zu den neuen Dokumenten.

## Alle Wege ins Archiv

| Weg | Wofür | Mehr dazu |
| --- | --- | --- |
| Hochladen, Ziehen und Ablegen | einzelne Dateien am Rechner | [häufigster Weg](#der-häufigste-weg) |
| Handy | Foto oder Datei aus einer anderen App | [Unterwegs mit dem Handy](#unterwegs-mit-dem-handy) |
| Eingangsordner | Scanner und Netzwerkfreigaben | [Eingangsordner](#eingangsordner) |
| Mails importieren | `.eml`, MBOX, PST, OST | [Mails importieren](#mails) |
| Postfächer | IMAP, JMAP, Microsoft 365, Google | [Postfächer](postfaecher.md) |
| SMTP-Journal | jede Mail direkt vom Mailserver | [SMTP-Journal](smtp-journal.md) |
| Schnittstelle | eigene Programme | [REST-API](api.md) |
| Paperless-ngx | Umzug mit allen Dokumenten | [Umzug](umzug.md) |

## Unterwegs mit dem Handy

Am Handy klappt „Menü“ oben die Navigation auf. Nach dem Wechsel auf eine andere Seite ist sie wieder zu.

### App installieren

Du legst Belegt als App auf den Startbildschirm. Das braucht HTTPS (oder `localhost`).

- **Chrome oder Edge:** „App installieren“ oder „Zum Startbildschirm hinzufügen“.
- **iPhone:** in Safari über Teilen → „Zum Home-Bildschirm“.
- **Daten:** Die Dokumente bleiben auf dem Server. Auf dem Gerät speichert die App nur die Hinweisseite für den Fall ohne Verbindung.
- **Eingebettet:** Läuft Belegt in einem Portal ([Einbetten](einbetten.md)), gibt es die App nicht.

### Aus anderen Apps an Belegt teilen

Ist die App auf Android (Chrome, Edge, Samsung Internet) installiert, steht Belegt im Menü „Teilen“ anderer Apps, für
PDFs, Bilder, Office-Dateien und Mails (`.eml`).

1. Teile die Datei an Belegt. Sie landet zuerst nur auf dem Handy, auf der Seite **Geteilte Dateien**.
2. Tippe auf **In den Eingang**, um sie hochzuladen. **Verwerfen** löscht sie.

- **Abbruch:** Nur die Dateien, die noch nicht angekommen sind, bleiben stehen. Ein zweiter Versuch legt nichts doppelt an.
- **Anmeldung:** Nach einer nötigen Anmeldung kommst du zurück zu den Dateien.
- **Abmelden:** Belegt löscht dabei, was noch nicht hochgeladen ist.
- **Wer:** Hochladen darf nur der Inhaber.
- **iPhone und Firefox:** Das Teilen an eine Web-App gibt es dort nicht; nimm **Hochladen**.

### Foto aufnehmen

Im Eingang öffnet **Foto aufnehmen** auf dem Handy die Kamera, auch auf dem iPhone, am Rechner die Auswahl für Bilder.
Jedes Foto geht sofort in den Eingang. Für mehrseitige Belege ist ein Scan als PDF besser
([Trennblätter](#trennblätter)).

## Eingangsordner

Mit `EINGANG_ORDNER` überwacht der Worker einen Ordner, etwa das Ziel eines Scanners oder eine Netzwerkfreigabe.
[So richtest du ihn ein](dienste.md#eingangsordner). Netzwerkscanner können per [FTP oder SMB](scannen.md) hineinschreiben.

- **Takt:** Alle 5 Sekunden nimmt der Worker jede Datei auf, die sich seit dem letzten Blick nicht verändert hat. Was der Scanner noch schreibt, wartet.
- **Quelle:** Das Dokument steht mit „Ordner“ im Archiv.
- **Entfernen:** Erst wenn die Datei im Archiv liegt, auch von früher ([Doppelte Dateien](#doppelte-dateien)), entfernt Belegt sie aus dem Ordner.
- **Tags:** Mit `EINGANG_ORDNER_TAGS=true` wird jede Ebene der Unterordner zu einem [Tag](ordnung.md): `Steuer/2026/beleg.pdf` bekommt „Steuer“ und „2026“.

Fehlt ein Tag, legt Belegt ihn an; Groß- und Kleinschreibung zählen nicht. Ohne die Einstellung bleiben Unterordner
ohne Bedeutung.

??? note "Was der Worker liegen lässt oder nach `fehler/` verschiebt"
    - **Unterordner** liest der Worker mit.
    - **Liegen bleiben** versteckte Dateien (Punkt am Anfang) und temporäre (`.tmp`, `.part`, `~$…`). Verknüpfungen (Symlinks) folgt er nicht.
    - **Einmal im Log:** ein Unterordner, den er nicht lesen darf, und eine Datei, deren Name nicht in UTF-8 geschrieben ist. Er überspringt beide.
    - **Zu groß:** Dateien über 100 MB verschiebt er nach `fehler/` im Ordner.
    - **Leer:** erst, wenn die Datei 10 Minuten lang leer blieb (mancher Scanner legt sie zuerst an). Dort bleibt sie, bis du sie klärst.
    - **Ausfall:** Sind Datenbank oder Speicher nicht erreichbar, bleibt die Datei im Ordner, und der Worker versucht es wieder.
    - **Scanner schreibt nach einer Pause weiter:** Die Datei bleibt liegen und kommt vollständig ins Archiv, sobald sie sich nicht mehr ändert. Der zuerst aufgenommene Teil bleibt als eigenes Dokument.

??? note "Was Belegt vor dem Entfernen prüft"
    Belegt liest und prüft das Original im Speicher. Fehlt es, legt Belegt es aus der Datei neu ab, ein beschädigtes auch.
    Nur im [Bucket](s3.md) ersetzt es kein beschädigtes: Dann kommt die Datei nach `fehler/`, und das Log nennt den Grund.

## Trennblätter

So scannst du viele Belege auf einmal:

1. Drucke das Trennblatt. Es liegt unter **Quellen › Scannen** (`/api/trennblatt.pdf`).
2. Leg zwischen zwei Belege je ein Trennblatt.
3. Scanne den Stapel in den Eingangsordner.

Aus `stapel.pdf` werden `stapel-1.pdf`, `stapel-2.pdf` … Jedes Teil ist ein eigenes Dokument mit eigener
[Archivnummer](einordnen.md#archivnummer). Die Trennblätter und der Stapel selbst kommen nicht ins Archiv.

- **Code:** Das Blatt trägt einen QR-Code und einen Code 128 mit `BELEGT-TRENNER` (anders mit `TRENNBLATT_CODE`).
- **Bleibt, wie es ist:** ein PDF ohne Trennblatt oder mit mehr als 200 Seiten.
- **Nicht teilbar** (kaputtes PDF, länger als das Zeitlimit): Belegt nimmt den Stapel unverändert auf.
- **Schnittstelle:** `POST /api/dokumente?trennen=1` teilt beim Hochladen genauso ([API](api.md)).
- **Zu viele Stapel:** Der Server teilt höchstens zwei zugleich, vier weitere warten. Darüber hinaus antwortet er mit 503 und `Retry-After`, statt ungeteilt aufzunehmen.

## Mails importieren { #mails }

Im Eingang oder Archiv importierst du mit „Mails importieren“ eine `.eml`, eine MBOX (Export aus Thunderbird oder
Google Takeout) oder eine [PST- oder OST-Datei](#outlook-datendateien-pst-ost).

Eine Mail wird als Original (`.eml`) aufbewahrt. Daraus liest Belegt Absender, Empfänger, Cc, Betreff, Datum, den Text
und die Anhänge.

- **Archive:** Belegt teilt eine MBOX an den Trennzeilen („From …“) in einzelne Mails.
- **Dokumente:** Jede Mail wird ein Dokument (`message/rfc822`), jeder Anhang ein eigenes Dokument mit Verweis auf seine Mail. Beides ist versiegelt.
- **Prüfsumme und Unterhaltung:** Anhänge bekommen ihren eigenen SHA-256. Antworten hängen über `In-Reply-To` und `References` an ihrer Unterhaltung.
- **Doppelt:** Eine Mail mit denselben Rohdaten nimmt Belegt nicht zweimal auf; ein wiederholter Import ist harmlos.
- **Fehler:** Scheitert eine von mehreren gewählten Dateien, kommen die übrigen trotzdem dran.
- **Ansicht:** Auf der Seite einer Mail stehen Kopf, Text, Anhänge und die Unterhaltung.
- **Leere Mails**, auch nur aus Leerzeichen, nimmt Belegt auf keinem Weg auf ([Details](postfaecher.md#leere-mails)).

??? note "Mails, die sich nicht zerlegen lassen, und sehr große Mails"
    Maßgeblich ist immer das Original. Auch eine Mail, die sich nicht zerlegen lässt, kommt Byte für Byte ins Archiv.
    Auf ihrer Seite steht nur, was sich lesen ließ, etwa Absender und Betreff ohne Text und Anhänge.

    - **Zu große Angaben:** Dasselbe gilt für Angaben, die nicht in die Datenbank passen, etwa eine überlange Message-ID. Von sehr viel Text zeigt und durchsucht Belegt den Anfang.
    - **Mehr als 1.000 Anhänge:** 1.000 werden eigene Dokumente, Dateien vor Bildern aus dem Text. Wie viele nur im Original stehen, sagt ein Hinweis über dem Text.
    - **Log:** Zu all dem steht dort die ID des Dokuments.
    - **Cc „nicht erfasst“:** Die Mail wurde archiviert, bevor Belegt Cc gespeichert hat. Im Original ist Cc enthalten.

## Outlook-Datendateien (PST, OST)

„Mails importieren“ nimmt auch eine PST oder OST aus Outlook, höchstens 100 MB. Eine größere teilst du in Outlook auf.
Die Datei selbst kommt unverändert als eigenes Dokument ins Archiv; sie ist das Original.

Outlook speichert Mails als Felder, nicht als MIME. Belegt baut aus jeder eine `.eml` und nimmt sie wie jede andere Mail
auf.

- **Kopfzeilen:** wie sie beim Empfang ankamen, sonst aus Absender, Empfängern, Betreff und Datum; dazu Text, HTML und Anhänge.
- **Kommt mit:** angehängte Nachrichten (als `.eml`), Unzustellbar-Meldungen, Lesebestätigungen, Besprechungsanfragen.
- **Kommt nicht mit:** Termine, Kontakte, Aufgaben, Notizen und Feeds.
- **Was fehlt:** Lässt sich eine Mail, ein Ordner oder ein Anhang nicht übernehmen (etwa ein OLE-Objekt), kommt der Rest trotzdem; das Ergebnis nennt die Zahl.
- **Gelöschte Reste:** Stehen mehr Mails in der Datei, als ihr Ordner angibt, übernimmt Belegt auch diese nicht und zählt sie mit.

### Abgebrochener oder wiederholter Import

Belegt liest die Datei in einem [eigenen Prozess](absicherung.md#kindprozesse). Kommt eine halbe Minute lang nichts
mehr oder braucht das Lesen mehr als 3 GiB Arbeitsspeicher, bricht es ab.

- **Unvollständig:** Die Mails bis dahin und die Datei selbst sind archiviert. Das Ergebnis sagt es, aber nicht, wie viele Mails fehlen.
- **Reparieren:** Outlook repariert solche Dateien mit `SCANPST.EXE`; importiere sie danach noch einmal.
- **Zweiter Import:** ergänzt, was fehlte; unveränderte Mails erkennt Belegt als vorhanden.

!!! note "OST-Dateien, die du mit Belegt 0.1.4 oder älter importiert hast"
    Importiere sie noch einmal: Aus langen Ordnern las Belegt damals nur den Anfang. Mails, die Belegt heute
    vollständiger liest, kommen als neue Dokumente neben die alten: solche mit angehängter Nachricht, die fehlte, und
    solche ohne Kopfzeilen, aber mit Kopie oder Blindkopie.

    **Kopie und Blindkopie:** Ohne Kopfzeilen in der Datei, etwa bei gesendeten Mails, stellte Belegt bis 0.1.4 alle
    Empfänger unter „An“, auch CC und BCC. Diese Mails bleiben, wie sie sind: Ihr Original ist gesperrt, und Belegt kann
    sie nicht sicher erkennen.

    Ein neuer Import legt sie richtig als eigene Dokumente an; für diese gilt die
    [Regel zu Blindkopien](mitarbeiter-mails.md#blindkopien). Die alten kann der Inhaber danach mit einem Tag vor
    Mitarbeitern verbergen.

## Doppelte Dateien { #doppelte-dateien }

Dieselbe Datei (gleicher SHA-256 des Originals) kommt nur einmal ins Archiv. Was mit dem zweiten Exemplar geschieht:

| Weg | Was passiert |
| --- | --- |
| Hochladen, Foto, Teilen | nichts Neues; unter der Liste steht „liegt schon im Archiv“ mit Link auf die Archivnummer |
| Schnittstelle, MCP | `409` mit `vorhanden` (ID, Archivnummer, [REST-API](api.md)); das MCP-Werkzeug meldet Fehler mit beidem |
| Eingangsordner | nichts Neues; die Datei verschwindet aus dem Ordner, der Worker loggt Datei und Archivnummer |
| Mail | die Mail kommt ins Archiv; ihr Anhang verweist versiegelt aufs vorhandene Dokument („lag schon im Archiv“) |

- **Nach einer Löschung:** Ein Dokument mit bestätigter Löschung zählt nicht; dieselbe Datei kommt danach wieder neu ins Archiv.
- **Mitarbeiter:** Wer das vorhandene Dokument nicht sehen darf, erfährt nur, dass die Datei vorliegt, ohne Archivnummer und Link ([Zugänge](zugaenge.md#mitarbeiter)).
- **Mail mit fremdem Anhang:** Liegt ein Anhang außerhalb seines Sichtbereichs, sieht er die Mail nicht, denn die `.eml` enthält die Datei.
- **Eigene Prüfung:** [Seiten bearbeiten](dokument.md#seiten-bearbeiten) und der [Umzug aus Paperless-ngx](umzug.md) prüfen auf ihre Weise.

## Suchen { #suche }

Volltext, Filter und Mail-Kürzel beschreibt [Suchen und filtern](suche.md#suche).

## Text und E-Rechnungen { #text-und-e-rechnungen }

Welchen Text Belegt liest und wie es E-Rechnungen erkennt, steht unter [E-Rechnungen](e-rechnungen.md).

## Postfächer, Firmenpostfächer und Journal { #postfaecher }

Mails kommen auch von selbst ins Archiv:

- **[Postfächer](postfaecher.md):** IMAP, JMAP, Microsoft 365 und Google abrufen.
- **[Alle Postfächer einer Firma](firmenpostfaecher.md):** Microsoft 365 und Google Workspace ohne Anmeldung jeder Person.
- **[SMTP-Journal](smtp-journal.md):** Der Mailserver schickt jede Mail selbst an Belegt, auch mit Blindkopien.

<span id="firmenpostfaecher"></span><span id="firmenpostfaecher-google"></span><span id="smtp-journal"></span>
