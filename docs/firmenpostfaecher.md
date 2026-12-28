---
title: "Alle Postfächer einer Firma archivieren"
description: >-
  Alle Postfächer aus Microsoft 365 oder Google Workspace auf einmal archivieren, ohne Anmeldung jeder Person: Rechte, PowerShell und Grenzen.
---

# Firmenpostfächer anbinden { #firmenpostfaecher }

Du bindest alle Postfächer einer Firma an, ohne dass sich jede Person anmeldet. Belegt ruft sie nur lesend ab.

1. **Fachlich klären** (siehe unten).
2. **App einrichten:** [Microsoft 365](#app-in-microsoft-entra-id) oder [Google Workspace](#firmenpostfaecher-google).
3. Unter **Quellen › Ganze Firma aus …** hinterlegt der Inhaber einmal den Zugang.
4. Wähle die Postfächer, mit allen Ordnern (Vorgabe) oder nur Posteingang und Gesendet.

!!! warning "Vorher klären, am besten mit einer Fachperson"
    Wie geht ihr mit privaten Mails in den Postfächern um, wie informiert ihr die Beschäftigten, und ist der Betriebsrat
    zu beteiligen? Belegt entscheidet das nicht.

Nur der Inhaber richtet den Zugang ein, wählt aus und sieht die Liste. Das Geheimnis liegt verschlüsselt in der
Datenbank und steht in keiner Antwort, keinem Log und keinem Protokoll. Nicht angebundene Personen nennt das Protokoll
nicht.

## Welche Ordner Belegt abruft

Das gilt für Microsoft 365; Google Workspace kennt [Labels statt Ordner](#firmenpostfaecher-google).

| Wahl | Ergebnis |
| --- | --- |
| Alle Ordner | auch Unterordner und Ordner, in die Outlook-Regeln verschieben; ein Eintrag je Postfach |
| Nur Posteingang und Gesendet | ein Eintrag je Ordner, ohne Unterordner; von Regeln Verschobenes fehlt |

- **Neue Ordner:** Belegt liest die Liste bei jedem Abruf; ein neuer Ordner kommt ohne Klick dazu.
- **„Welche Ordner?“** zeigt dem Inhaber, was abgerufen wird, was nicht, und Fehler einzelner Ordner. Sie halten die übrigen nicht auf.
- **Abbrüche:** Reißt die Verbindung zweimal hintereinander ab, macht der nächste Abruf mit den übrigen weiter.
- **Online-Archiv:** archiviert Belegt nicht.

### Ausgenommene Ordner

Entwürfe, Papierkorb, Spam, Postausgang, Kalender, Kontakte, Aufgaben und Notizen, je mit Unterordnern. Exchange
kennzeichnet sie nicht; Belegt erkennt sie am Namen auf der obersten Ebene, in den verbreiteten Sprachen.

!!! warning "Nach dem ersten Abruf nachsehen"
    Heißt ein selbst angelegter Ordner ganz oben genauso, etwa „Notizen“, fehlt er. Kennt Belegt einen Namen nicht, ruft
    es den Ordner ab. Prüfe unter **Welche Ordner?**.

### Gesendet und Ordner anderer

- **Gesendet:** Belegt erkennt den Ordner am Namen, etwa „Gesendete Elemente“ oder „Sent Items“, und bindet alle an.
- **Später dazu:** Bei „alle Ordner“ kommt er von selbst mit, sonst wähl das Postfach noch einmal aus. Angebundenes bleibt.
- **Fremde Ordner:** Listet der Server öffentliche Ordner oder die anderer Personen, ruft „alle Ordner“ sie mit ab. Ob Exchange Online das tut, ist nicht geprüft.

### Auswahl ändern

- **Auf alle Ordner:** Die einzelnen Einträge bleiben bei ihrem Eintrag, solange sie aktiv sind.
- **Zurück auf einzelne:** Deaktiviere oder entferne unter **Postfächer** den Eintrag mit allen Ordnern und wähl neu „Nur Posteingang und Gesendet“.
- **Wieder alle:** Der Eintrag holt nach, was inzwischen in die übrigen Ordner kam.

## Was im Betrieb passiert

- **Verschoben:** Eine Mail kommt nicht doppelt. Ein umbenannter Ordner wird neu geholt und als vorhanden erkannt. Ein gelöschter fällt weg, Archiviertes bleibt.
- **Gelöscht vor dem Abruf:** Dann fehlt die Mail; das [SMTP-Journal](smtp-journal.md) erfasst neue Mails davon unabhängig.
- **Abgleich:** einmal am Tag, auch während eines langen Abrufs, sofort mit **Jetzt abgleichen**.
- **Neu und verschwunden:** Belegt meldet Postfächer auf der Seite und per [Benachrichtigung](benachrichtigungen.md). Neue werden erst archiviert, wenn du sie wählst.
- **Verschwunden:** Belegt ruft nicht mehr ab, ein laufender Abruf endet mit der nächsten Mail. Archiviertes bleibt.
- **Fehler** eines Postfachs stehen dort; die übrigen laufen weiter.
- **Erster Abruf:** Postfächer laufen nacheinander. Binde viele große nach und nach an.

### Adressen, die sich ändern

- **Neue Adresse:** Belegt erkennt das Postfach an seiner Kennung beim Anbieter; Abruf und Name folgen der neuen Adresse.
- **Neu vergebene Adresse:** Bekommt eine andere Person die Adresse eines gelöschten Kontos, ist das ein neues Postfach, das du eigens wählst.

!!! warning "Nach dem Löschen eines Kontos: erst abgleichen"
    Bis zum nächsten Abgleich kann Belegt unter der alten Anbindung Mails der neuen Person abholen, wenn die App ihr
    Postfach öffnen darf. Klick nach dem Löschen auf **Jetzt abgleichen**, bevor du die Adresse neu vergibst.

## Was archiviert wird

Die Mail, wie Exchange sie per IMAP liefert, unverändert. Dass das Byte für Byte der Mail beim Versand entspricht,
sichert Microsoft nicht zu. Wer das braucht, nimmt für neue Mails das [SMTP-Journal](smtp-journal.md).

**Interne Mails:** Liefert Exchange Kopie und Original mit gleichen Rohdaten, liegt die Mail einmal im Archiv. Weichen
die Köpfe ab, sind es zwei Dokumente.

## App in Microsoft Entra ID

Lege eine eigene App an, nicht die [von den Einzelpostfächern](postfaecher.md#microsoft-365-und-google), damit jede nur
ihre Rechte hat.

1. **App registrieren,** nur für das eigene Verzeichnis, ohne Weiterleitungsadresse.
2. **Anwendungsberechtigungen** (nicht delegierte) hinzufügen: `IMAP.AccessAsApp` (Office 365 Exchange Online) und `User.Read.All` (Microsoft Graph).
3. **Administratorzustimmung** erteilen.
4. **Geheimen Clientschlüssel** anlegen und den Ablauf notieren. Läuft er ab, scheitert der Abruf; den neuen trägst du unter **Firmenzugang ändern** ein.

`IMAP.AccessAsApp` allein öffnet kein Postfach: Exchange lässt die App nur in Postfächer, die du freigibst. Microsoft
nennt dafür nur `FullAccess`, das auch Schreiben erlaubt; Belegt öffnet nur lesend. Gib deshalb nur frei, was ins Archiv
soll.

## Freigabe in Exchange Online

Einmal in PowerShell, als Exchange-Administrator. Die Objekt-ID steht in Entra ID unter **Unternehmensanwendungen**,
nicht unter App-Registrierungen.

```powershell
Install-Module ExchangeOnlineManagement
Connect-ExchangeOnline -Organization "firma.onmicrosoft.com"

$app = New-ServicePrincipal -AppId "<Anwendungs-ID>" -ObjectId "<Objekt-ID>" -DisplayName "Belegt"

# Nur diese Postfächer
$postfaecher = "anna@firma.de", "rechnung@firma.de"
# Oder alle Postfächer von Personen und alle freigegebenen:
# $postfaecher = (Get-EXOMailbox -ResultSize Unlimited -RecipientTypeDetails UserMailbox,SharedMailbox).PrimarySmtpAddress

foreach ($p in $postfaecher) {
  Add-MailboxPermission -Identity $p -User $app.Identity -AccessRights FullAccess -AutoMapping $false
}
```

- **Neues Postfach:** den Befehl der Schleife wiederholen; `$app` holst du mit `Get-ServicePrincipal -Identity "Belegt"`.
- **IMAP** muss am Postfach an sein (`Get-CASMailbox`, Vorgabe an), sonst `Set-CASMailbox -Identity $p -ImapEnabled $true`.
- **Zurücknehmen:** `Remove-MailboxPermission`. Eine Freigabe kann eine Weile brauchen.
- **Liste in Belegt:** zeigt alle Konten, auch ohne Freigabe oder Postfach; beim Anbinden sagt Belegt, wenn es nicht hineinkommt.

### Zugang in Belegt eintragen

Trag Mandant (Verzeichnis-ID oder Domain), Anwendungs-ID, Clientschlüssel und ein freigegebenes Postfach zum Prüfen ein.
Belegt prüft Anmeldung, Liste und Postfach und speichert erst dann.

??? note "Zugang entfernen oder wechseln"
    - **Entfernen oder anderer Mandant:** erst, wenn alle Postfächer daraus entfernt oder deaktiviert sind. Belegt löscht dabei das Geheimnis.
    - **Protokoll vorhanden:** Gibt es zu einem Postfach schon ein Protokoll der [Aktionen](mail-aktionen.md#nach-dem-abholen), bleibt es deaktiviert in der Liste; ohne Zugang lässt es sich nicht einschalten.
    - **Neuer Zugang:** Du bindest neu an; der Eintrag bekommt eine Nummer hinter dem Namen.

## Google Workspace { #firmenpostfaecher-google }

Belegt liest die Mails über die Gmail API mit einem Dienstkonto, nur mit Leserechten. Das geht nur mit einer Domain in
Google Workspace, nicht mit privaten Gmail-Konten.

!!! note "Noch nicht mit einer echten Domain erprobt"
    Die Anbindung ist bisher nur gegen einen nachgebauten Server getestet. Binde zuerst ein einzelnes Postfach an und
    vergleiche die Zahl der Mails.

### In Google Cloud

Als Person mit Rechten im Projekt:

1. Ein eigenes Projekt anlegen und darin **Gmail API** und **Admin SDK API** aktivieren.
2. Ein **Dienstkonto** ohne Rolle im Projekt anlegen und seine numerische Client-ID notieren.
3. Schlüssel für Dienstkonten erlauben (siehe Kasten).
4. Einen **Schlüssel** im Format JSON erstellen.

??? note "Organisationen seit Mai 2024 verbieten solche Schlüssel von Haus aus"
    Unter **Organisationsrichtlinien** nimmt die Administration nur dieses Projekt von der Regel
    `iam.managed.disableServiceAccountKeyCreation` aus (älter: `iam.disableServiceAccountKeyCreation`).

### In der Admin-Konsole

Als Super Admin: **Sicherheit › Zugriffs- und Datenkontrolle › API-Steuerung › Domainweite Delegierung verwalten › Neu
hinzufügen**. Trag die Client-ID ein und genau diese zwei Bereiche:

```text
https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/admin.directory.user.readonly
```

### In Belegt

Unter **Quellen › Ganze Firma aus Google Workspace** brauchst du die Schlüsseldatei, ein Konto deiner Domain, das Nutzer
lesen darf, und eine Adresse zum Prüfen. Lösch die Datei danach. Eine neue Freigabe kann bis zu 24 Stunden brauchen.

!!! warning "Der Schlüssel öffnet jedes Postfach der Domain"
    Die domainweite Delegierung gilt für alle Konten, nicht nur für die ausgewählten. Belegt ruft nur ab, was du
    anbindest, und kann nichts ändern oder senden; wer den Schlüssel hat, kann aber jede Mail lesen.

    Heb die Datei
    nirgends auf und lösch den Schlüssel in Google Cloud, wenn er überflüssig ist oder in falsche Hände kam.

### Was bei Google anders ist

- **Alle Mails:** jede einmal, auch archivierte; ohne Spam, Papierkorb, Entwürfe und Chats. Was aus Spam oder Papierkorb zurückkommt, folgt beim nächsten Abruf.
- **Nur Posteingang und Gesendet:** je Label ein Eintrag. Was ein Filter vorbeiführt oder jemand vorher archiviert, fehlt.
- **Keine Aktion nach dem Abholen:** Dafür bräuchte Belegt Schreibrechte auf jedes Postfach der Domain.
- **Kein Zurücklegen:** Auch dafür fehlt das Schreibrecht.
- **Dauer:** Google begrenzt Abfragen je Konto und Minute; ein großes Postfach braucht Stunden bis Tage. Nach etwa fünf Minuten sind andere dran.
- **„Noch nicht fertig“** am Postfach ist kein Fehler; es geht genau dort weiter.
- **Eine Mail kommt nicht an:** Belegt macht weiter; Postfach und Startseite zeigen die Zahl, das Postfach gilt trotzdem als abgerufen. Jeder Abruf versucht es wieder.
- **Fehler** ist es, wenn zehn neue in Folge scheitern oder wegen Netz oder Server gar nichts ankommt.
- **Täglicher Vergleich:** Sonst fragt Belegt nur nach Änderungen; einmal am Tag liest es alle Kennungen und findet Fehlendes.
- **Rohdaten:** unverändert, wie die Gmail API sie liefert. Byte-Gleichheit mit dem Versand sichert Google nicht zu; dafür gibt es das [SMTP-Journal](smtp-journal.md).
- **Gruppen** sind keine Postfächer und stehen nicht in der Liste.
