---
title: "Eingang, Mails und Suche"
description: >-
  Dokumente und Mails nach Belegt bringen: Hochladen, Handy, IMAP, JMAP, Microsoft 365, Google, SMTP-Journal, PST, Volltext, E-Rechnungen und Vorschläge.
---

# Eingang

Was ankommt, wird zuerst unverändert gesichert und landet dann im Eingang. Dort legst du fest, was es ist; die Art
bestimmt die Frist ([Fristen](fristen.md)).

## Suche oben

Oben auf jeder Seite steht eine Suche; „/“ springt hinein. Schon beim Tippen zeigt sie passende Dokumente (Volltext)
und Tags, Korrespondenten und Dokumenttypen. Ein Klick öffnet das Dokument oder das Archiv mit diesem Filter, Enter
das Archiv mit der Suche. Im Archiv steht unter jedem Treffer ein Ausschnitt aus dem Text, das Suchwort markiert:
So sieht man, warum ein Dokument gefunden wurde, auch wenn das Wort nicht im Namen steht.

## Stand der Verarbeitung

Nach dem Eingang liest der Worker den Text jedes Dokuments (bei Scans mit Texterkennung). Die Glocke oben neben der
Suche zeigt, wie viele noch warten; bis dahin findet die Volltextsuche sie nur über Name und Ordnung. Ist alles
gelesen, laden die Listen von selbst neu. Die Glocke sehen Inhaber und Steuerberatung.

## Ziehen und ablegen

Dateien lassen sich auf jeder Seite ins Fenster ziehen. Belegt zeigt eine Fläche zum Ablegen, lädt die Dateien hoch
und meldet unten rechts, wie viele aufgenommen sind und wie viele schon im Archiv lagen; „Zum Eingang“ führt zu ihnen.
Das gilt für alle, die hochladen dürfen.

## Startseite

Ganz oben steht der nächste Schritt: Dokumente einordnen oder das erste Dokument hochladen, jeweils mit einem Knopf,
sonst „Alles erledigt“. Das sehen der Inhaber und Mitarbeiter mit dem Recht „bearbeiten“. Im leeren Archiv stehen
darunter, eingeklappt, die anderen Wege (Postfach, Paperless-ngx, App); die sieht nur der Inhaber.

Darunter zeigt die Startseite, was ansteht, mit kleinen Diagrammen (Verlauf der letzten zwölf Monate,
Anteil eingeordnet, Belegung des Datenträgers): wie viel im Eingang liegt, wie viele Dokumente das Archiv hat und
wie viele in diesem Jahr eingingen, offene Löschanträge, aktive Sperren mit der Zahl der Dokumente darunter, die Größe
der Originale (jede Datei einmal) und die Fristen, die in den nächsten 90 Tagen enden, mit dem Tag, ab dem das
Dokument löschbar ist. Daneben der Zustand der Quellen (letzter Abruf oder Fehler jedes Postfachs, das letzte Dokument
aus dem Eingangsordner, der letzte Umzug aus Paperless-ngx) und der Unveränderbarkeit: das Ergebnis der letzten
[täglichen Prüfung](pruefung.md#taegliche-pruefung) von Hash-Kette und Siegeln und der letzte Zeitstempel. Gelöschte
Dokumente zählen nirgends mit.

Darunter stehen links die gespeicherten Ansichten, rechts untereinander Unveränderbarkeit, Fristen, Quellen und
Betrieb, jede Karte so hoch wie ihr Inhalt. Für jede Ansicht, die du für die Startseite gewählt hast, stehen dort die Zahl der Treffer
und die ersten fünf Dokumente mit Vorschaubild, Korrespondent, Eingang und Tags. In der Seitenleiste steht die Zahl
der Treffer neben jeder gespeicherten Ansicht.

Unter „Kacheln wählen“ zeigst du [gespeicherte Ansichten](ordnung.md#gespeicherte-ansichten) als Kacheln, jede mit der
Zahl der Treffer und den ersten fünf in ihrer Sortierung. Die Auswahl gilt für deinen Zugang. Die Steuerberatung sieht
dieselbe Startseite ohne den nächsten Schritt; der Prüfer nur die Zahlen seines Zeitraums und die Kette, nichts zu Löschanträgen, Sperren,
Quellen und Speicher; ein [Mitarbeiter](zugaenge.md#mitarbeiter) nur die Zahlen seines Sichtbereichs. Der Eingang selbst liegt unter `/eingang`.

![Startseite mit Zahlen zu Eingang, Archiv, Löschanträgen, Sperren und Speicher, Fristen der nächsten 90 Tage, Quellen, Unveränderbarkeit und einer Kachel aus einer gespeicherten Ansicht](assets/screenshot-start.png)

## Schnell einordnen

„Schnell einordnen“ im Eingang öffnet das erste Dokument im Schnellmodus: Die Tasten 1 bis 7 wählen die Art (in der
Reihenfolge der Auswahl), Enter ordnet ein und öffnet das nächste Dokument, ← und → blättern. Titel und Korrespondent
lassen sich weiter tippen; nach dem letzten Dokument geht es zurück in den leeren Eingang. Enter ordnet jedes Dokument
nur einmal ein: Ein zweites Enter, während noch gespeichert wird, und die Wiederholung eines gehaltenen Enter tun nichts,
damit kein Dokument ungesehen eingeordnet wird.

## Archivnummer

Jedes Dokument bekommt beim Eingang eine Archivnummer (ASN), fortlaufend in der Reihenfolge des Eingangs: 1, 2, 3 …
Sie steht in der Liste und auf der Seite des Dokuments, damit du sie etwa auf das Papier schreiben kannst. Postgres
vergibt sie in derselben Transaktion wie das Dokument und versiegelt sie; ändern, löschen oder ein zweites Mal vergeben
lässt sie sich nicht. Scheitert eine Aufnahme, bleibt ihre Nummer unbenutzt, es kann also Lücken geben. Dokumente, die
vor der Archivnummer eingegangen sind, haben ihre Nummer nach der Zeit ihres Eingangs bekommen.

## Unterwegs mit dem Handy

Am Handy steht oben nur eine schmale Leiste mit „Menü“; darunter kommen gleich Suche und Inhalt. Das Menü klappt die
Navigation auf und nach dem Wechsel auf eine andere Seite wieder zu.

**App installieren.** Belegt lässt sich als App auf den Startbildschirm legen: in Chrome oder Edge über „App
installieren“ bzw. „Zum Startbildschirm hinzufügen“, auf dem iPhone in Safari über Teilen → „Zum Home-Bildschirm“. Das
braucht HTTPS (oder `localhost`). Die App ist dieselbe Oberfläche in einem eigenen Fenster; die Dokumente bleiben auf
dem Server. Ohne Verbindung zeigt sie nur einen Hinweis, denn gespeichert wird auf dem Gerät nichts außer dieser
Hinweisseite. Eingebettet in ein Portal ([Einbetten](einbetten.md)) gibt es die App nicht.

**Teilen an Belegt.** Ist die App auf Android (Chrome, Edge, Samsung Internet) installiert, steht Belegt im Menü
„Teilen“ anderer Apps, für PDFs, Bilder, Office-Dateien und Mails (`.eml`). Die Dateien landen zuerst nur auf dem
Handy, auf der Seite **Geteilte Dateien**; erst **In den Eingang** lädt sie hoch, **Verwerfen** löscht sie. Bricht das Hochladen ab, bleiben nur die
Dateien stehen, die noch nicht angekommen sind; ein zweiter Versuch legt nichts doppelt an. Bist du
nicht angemeldet, meldest du dich an und kommst danach zurück zu den Dateien. Beim Abmelden löscht Belegt geteilte
Dateien, die noch nicht hochgeladen sind. Hochladen darf nur der Inhaber. Auf dem iPhone und in Firefox gibt es das
Teilen an eine Web-App nicht; dort lädst du über **Hochladen** hoch.

**Foto aufnehmen.** Im Eingang öffnet **Foto aufnehmen** auf dem Handy die Kamera, auch auf dem iPhone, am Rechner die
Auswahl für Bilder. Jedes Foto geht sofort in den Eingang, danach nimmst du das nächste auf. Für mehrseitige Belege ist
ein Scan als PDF besser ([Trennblätter](#trennblätter)).

## Doppelte Dateien { #doppelte-dateien }

Dieselbe Datei (gleicher SHA-256 des Originals) kommt nur einmal ins Archiv, gleich ob hochgeladen, vom Handy geteilt,
aus dem Eingangsordner, über die Schnittstelle oder als Anhang einer Mail. Was mit dem zweiten Exemplar geschieht:

| Weg | Was passiert |
| --- | --- |
| Hochladen, Foto, Teilen | nichts Neues; unter der Liste steht „liegt schon im Archiv“ mit Link auf die Archivnummer |
| Schnittstelle, MCP | `409` mit `vorhanden` (ID und Archivnummer, [REST-API](api.md)); das MCP-Werkzeug meldet einen Fehler mit beidem |
| Eingangsordner | nichts Neues; die Datei verschwindet aus dem Ordner, und der Worker schreibt Datei und Archivnummer ins Log |
| Mail | die Mail selbst kommt ins Archiv; ihr Anhang wird kein zweites Dokument, sondern verweist auf das vorhandene (auf der Seite der Mail „lag schon im Archiv“). Der Verweis ist versiegelt wie ein Anhang |

Ein Dokument, dessen Löschung bestätigt ist, zählt nicht: Dieselbe Datei kommt danach wieder neu ins Archiv. Ein
[Mitarbeiter](zugaenge.md#mitarbeiter), der das vorhandene Dokument nicht sehen darf, erfährt nur, dass die Datei schon
vorliegt, ohne Archivnummer und Link. Eine Mail, deren Anhang auf ein Dokument außerhalb seines Sichtbereichs verweist,
sieht er nicht, denn die `.eml` enthält die Datei. Abgeleitete Dokumente ([Seiten bearbeiten](dokument.md#seiten-bearbeiten))
und der [Umzug aus Paperless-ngx](umzug.md) prüfen auf ihre eigene Weise.

## Eingangsordner

Mit `EINGANG_ORDNER` überwacht der Worker einen Ordner, etwa das Ziel eines Scanners oder eine Netzwerkfreigabe
([Betrieb](betrieb.md#eingangsordner)). Alle 5 Sekunden schaut er hinein und nimmt jede Datei auf, die sich seit dem
letzten Blick nicht verändert hat; was der Scanner noch schreibt, wartet bis zum nächsten Blick. Die Quelle des
Dokuments ist dann „Ordner“. Netzwerkscanner können per [FTP oder SMB](scannen.md) in den Ordner schreiben. Erst wenn die Datei im Archiv liegt, entfernt Belegt sie aus dem Ordner; eine Datei, die
schon im Archiv liegt, entfernt es nur ([Doppelte Dateien](#doppelte-dateien)). Schreibt der Scanner nach einer Pause weiter, während Belegt die Datei aufnimmt,
bleibt sie liegen und kommt vollständig ins Archiv, sobald sie sich nicht mehr ändert; der zuerst aufgenommene Teil
bleibt als eigenes Dokument.

Unterordner liest der Worker mit, versteckte Dateien (mit Punkt am Anfang) und temporäre (`.tmp`, `.part`, `~$…`)
lässt er liegen, und Verknüpfungen (Symlinks) folgt er nicht; einen Unterordner, den er nicht lesen darf, überspringt er
und meldet ihn einmal im Log. Dateien über 100 MB verschiebt er nach `fehler/` im Ordner, leere erst, wenn sie
10 Minuten lang leer geblieben sind (mancher Scanner legt die Datei zuerst an); dort bleiben sie liegen, bis du sie
klärst. Ist die Datenbank oder der Speicher gerade nicht
erreichbar, bleibt die Datei im Ordner, und der Worker versucht es wieder.

Mit `EINGANG_ORDNER_TAGS=true` bekommt jedes neue Dokument die Namen seiner Unterordner als [Tags](ordnung.md), jede
Ebene einen: `Steuer/2026/beleg.pdf` bekommt „Steuer“ und „2026“. Fehlt ein Tag, legt Belegt ihn an; einen
vorhandenen erkennt es ohne Unterschied zwischen Groß- und Kleinschreibung. Ohne die Einstellung bleiben Unterordner
ohne Bedeutung.

## Trennblätter

Damit du einen ganzen Stapel Belege in einem Rutsch scannen kannst, legst du zwischen zwei Belege ein Trennblatt. Es
liegt unter Quellen › Scannen zum Ausdrucken bereit (`/api/trennblatt.pdf`) und trägt einen QR-Code und einen Code 128
mit dem Inhalt `BELEGT-TRENNER` (anders mit `TRENNBLATT_CODE`). Ein PDF aus dem Eingangsordner teilt Belegt an jedem
Trennblatt; aus `stapel.pdf` werden `stapel-1.pdf`, `stapel-2.pdf` … Jedes Teil ist ein eigenes Dokument mit eigener
Archivnummer; die Trennblätter und der Stapel selbst kommen nicht ins Archiv, der Stapel ist nur das Transportmittel.
Beim Hochladen über die Schnittstelle teilt `POST /api/dokumente?trennen=1` genauso ([API](api.md)). Dabei teilt der
Server höchstens zwei Stapel zugleich, vier weitere warten; darüber hinaus antwortet er mit 503 und `Retry-After`, statt
den Stapel ungeteilt aufzunehmen.

Ein PDF ohne Trennblatt oder mit mehr als 200 Seiten bleibt, wie es ist. Lässt sich ein Stapel nicht teilen (kaputtes PDF, länger als das Zeitlimit),
nimmt Belegt ihn unverändert auf.

## Mails

Eine Mail wird als Original (`.eml`) aufbewahrt. Daraus liest Belegt Absender, Empfänger, Cc, Betreff, Datum, den Text
und die Anhänge; Anhänge bekommen ihren eigenen SHA-256. Antworten hängen über `In-Reply-To` und `References` an
ihrer Unterhaltung.

Mails importierst du im Eingang oder Archiv mit „Mails importieren“, als `.eml` oder als MBOX (Export aus
Thunderbird oder Google Takeout); Belegt teilt ein Archiv in einzelne Mails. Jede Mail wird ein Dokument
(`message/rfc822`), jeder Anhang ein eigenes Dokument mit Verweis auf seine Mail; beides ist versiegelt. Liegt ein Anhang
schon im Archiv, verweist die Mail auf das vorhandene Dokument ([Doppelte Dateien](#doppelte-dateien)). Eine Mail mit
denselben Rohdaten nimmt Belegt nicht zweimal auf, ein wiederholter Import desselben Archivs ist also harmlos. Auf der
Seite einer Mail stehen Kopf, Text, Anhänge und die Unterhaltung. Hat Belegt eine Mail archiviert, bevor es Cc
gespeichert hat, steht dort „nicht erfasst“; im Original ist Cc enthalten.

Maßgeblich ist immer das Original. Mails, die sich nicht zerlegen lassen, werden trotzdem archiviert, Byte für Byte: Auf
ihrer Seite stehen dann nur die Angaben, die sich lesen ließen, etwa Absender und Betreff ohne Text und Anhänge.
Dasselbe gilt für Angaben, die nicht in die Datenbank passen, etwa eine überlange Message-ID; von sehr viel Text zeigt
und durchsucht Belegt den Anfang. Im Log steht dazu ein Hinweis mit der ID des Dokuments.

## Postfächer { #postfaecher }

Unter Quellen › Postfächer legst du über „Postfach hinzufügen“ ein Postfach an: entweder mit deinem Konto bei Google oder Microsoft 365 (Ordner vorgewählt INBOX, mit „Ändern“ wählbar) oder mit Zugangsdaten (Name, Server, Benutzer, Passwort, Ordner; Art, Port und TLS stehen unter „Erweitert“). Der Worker
(`bun server/worker.ts`, eigener Prozess) holt alle `ABRUF_MINUTEN` neue Mails ab, nur lesend; im Postfach ändert
Belegt nur, was du als [Aktion nach dem Abholen](#nach-dem-abholen) einstellst. Er merkt sich je Postfach die letzte UID; nummeriert der Server das Postfach neu
(UIDVALIDITY), beginnt er von vorn, und doppelte Mails erkennt der Import. „Jetzt abrufen“ startet einen Abruf sofort. Je Postfach läuft höchstens ein Abruf zugleich (auch nach dem Anlegen und im Worker); läuft schon einer, tut der Klick nichts und sagt es.
Fehler stehen am Postfach. Beim Anlegen prüft Belegt zuerst die Verbindung (anmelden, Ordner öffnen, Ordnerliste;
bei JMAP Sitzung und Ordner) und bricht nach 15 Sekunden ab. Schlägt die Prüfung fehl, speichert Belegt nichts und
nennt den Grund (Anmeldung, Server, Ordner, Zeit); deine Eingaben bleiben stehen. Steht die Verbindung, startet der erste Abruf von selbst, und die Meldung verlinkt den Eingang. Das Passwort liegt verschlüsselt in der Datenbank (AES-256-GCM, Schlüssel
`BELEGT_SCHLUESSEL`) und erscheint weder in der Oberfläche noch im Audit-Log. Am Postfach steht bei erkanntem Grund nur ein fester Satz (etwa „Die Anmeldung beim Postfach ist fehlgeschlagen“), bei einem Fehler der eigenen Datenbank „Der Abruf ist an der Datenbank gescheitert“ (nie die Anweisung mit ihren Parametern), sonst die kurze Fehlermeldung ohne die Antwort des Servers und mit ersetzten Zugangsdaten; nur die Antwort auf das Anlegen zeigt dem Inhaber den Text des Servers, und enthält er Passwort oder Token (auch kodiert, ohne Beachtung der Groß-/Kleinschreibung), ersetzt Belegt ihn durch einen festen Satz. Anlegen darf nur der Inhaber: Die Prüfung verbindet sich mit jedem Host, den der Server erreicht. Bei IMAP läuft eine abgebrochene Prüfung bis zum Zeitlimit von imapflow im Hintergrund weiter, bei JMAP endet sie mit der Frist.

Name, Server, Port, TLS, Benutzer, Ordner und Passwort lassen sich ändern (ohne neues Passwort bleibt das alte). Bei IMAP
verlangt Belegt auch mit abgeschaltetem direktem TLS (etwa Port 143) verbindlich STARTTLS und bricht ohne Verschlüsselung
vor der Anmeldung ab. Server, Port, Benutzer oder das Abschalten von TLS eines Passwort-Postfachs gehen nur zusammen mit
einem neuen Passwort, damit das gespeicherte nicht an einen anderen Server oder (bei JMAP) unverschlüsselt geht. Ändert sich Server, Port, Benutzer oder Ordner,
beginnt der Abruf von vorn; bei einem anderen Server, Port oder Benutzer entfallen zudem die noch vorgemerkten Aktionen
(im Protokoll als entfallen), weil ihre UIDs zum alten Postfach gehörten. Bei einem Postfach
über Microsoft oder Google gehen nur Name und Ordner (mit allen Ordnern nur der Name); Passwort, Server, Port, TLS und Benutzer bleiben. Entfernen geht,
solange keine [Aktion nach dem Abholen](#nach-dem-abholen) vorgemerkt oder protokolliert wurde; danach nur Deaktivieren,
weil das Protokoll der Aktionen unveränderbar ist. Deaktivieren wirkt sofort: Ein laufender Abruf und laufende Aktionen
enden vor der nächsten Mail. Nach dem Aktivieren geht es dort weiter.

Mit der Art **JMAP** (etwa bei Stalwart) holt Belegt die Sitzung unter `https://<Server>:<Port>/.well-known/jmap` und
meldet sich mit Benutzer und Passwort an. Zeigt die Sitzung für API oder Download auf einen anderen Host oder Port,
bricht der Abruf ab, damit die Zugangsdaten nur an diesen Server gehen. Der Ordner ist sein Name oder seine Rolle (`INBOX` für den Posteingang).
Beim ersten Abruf kommt der ganze Ordner, danach nur, was seit dem letzten Abruf neu hineinkam oder hineinverschoben
wurde (`Email/changes`). Kennt der Server den alten Stand nicht mehr, holt Belegt den Ordner neu.

### Fehlende Mails { #fehlende-mails }

Gibt ein IMAP-Server (auch Microsoft 365) eine Mail nicht heraus oder liefert er sie leer, macht Belegt mit den übrigen
weiter. Die Zahl der fehlenden Mails steht am Postfach, und jeder Abruf versucht sie wieder. Kommt eine an, behandelt
Belegt sie wie jede neue Mail; ist sie im Postfach gelöscht, zählt sie nicht mehr.

Kommt gar nichts an, fragt Belegt nach einer Mail, die der Server schon einmal herausgab. Kommt auch die nicht, steht am
Postfach ein Fehler, bis der Server wieder liefert; dann holt der nächste Abruf das Fehlende nach. Liegt keine solche Mail
mehr im Ordner, steht der Fehler nur da, wenn aus diesem Postfach noch nie etwas ankam, sonst nur die Zahl. Für Google
Workspace gilt [das hier](#firmenpostfaecher-google).

Das hilft nicht in diesen Fällen:

- **Der Server nennt die Mail nicht:** Fehlt sie schon in seiner Liste, erfährt Belegt nichts von ihr.
- **Abgebrochene Verbindung:** Beendet der Server beim normalen Abholen jedes Mal an derselben Mail die Verbindung, bleibt
  der Abruf dort mit einem Fehler am Postfach stehen.
- **Zwei Einträge für denselben Ordner:** Hat ein älterer Eintrag die Mail geholt, zählt der neuere sie weiter.
- **Was vorher war:** Belegt merkt sich fehlende Mails erst seit der Version nach 0.1.4. Was ein Abruf davor überging,
  kommt nur, wenn du das Postfach neu anbindest: Dann holt Belegt es von vorn ab und erkennt, was schon im Archiv liegt.
- **JMAP:** Eine leer gelieferte Mail ist ein Fehler am Postfach, die übrigen kommen. Bis sie ankommt, holt jeder Abruf
  alles seit dem letzten Stand noch einmal.

**Leere Mails** nimmt Belegt auf keinem Weg auf, auch keine nur aus Leerzeichen und Zeilenenden. Beim Hochladen steht dort
ein Fehler, in einem Archiv (MBOX, PST) überspringt Belegt sie und nennt die Zahl, das SMTP-Journal lehnt sie ab. Bis
Version 0.1.4 wurde daraus ein leeres Dokument, und eine [Aktion nach dem Abholen](#nach-dem-abholen) konnte das Original
im Postfach löschen oder verschieben. Aktionen laufen für solche Dokumente nicht mehr. Du erkennst sie im Archiv am
Dateinamen „Mail.eml“ ohne Absender und Text; liegt das Original noch im Postfach, binde es neu an.

### Microsoft 365 und Google

Bei Microsoft 365 und Google meldet sich Belegt per OAuth an statt mit einem Passwort. Dafür registrierst du einmal
eine App beim Anbieter, mit `<BELEGT_URL>/api/oauth/rueckkehr` als Weiterleitungsadresse:

- **Microsoft Entra ID:** App-Registrierung (Web), delegierte Berechtigungen `IMAP.AccessAsUser.All` (Office 365
  Exchange Online) und `offline_access`, ein geheimer Clientschlüssel. In `.env`: `MICROSOFT_CLIENT_ID`,
  `MICROSOFT_CLIENT_SECRET`, für ein einzelnes Unternehmen `MICROSOFT_TENANT` (sonst `common`).
- **Google Cloud:** OAuth-Client vom Typ Webanwendung, Gmail-API aktiviert, Bereich `https://mail.google.com/`. In
  `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Für Konten außerhalb deiner eigenen Workspace-Organisation
  verlangt Google für diesen Bereich eine Prüfung der App.

Unter Quellen erscheint dann „Mit Microsoft 365 verbinden“ oder „Mit Google verbinden“. Nach der Anmeldung beim
Anbieter legt Belegt das Postfach mit der Adresse des Kontos an. Gespeichert ist nur das Refresh-Token, verschlüsselt
wie ein Passwort; vor jedem Abruf holt Belegt damit ein Access-Token.

### Firmenpostfächer { #firmenpostfaecher }

Mit Microsoft 365 oder Google Workspace bindest du alle Postfächer einer Firma auf einmal an, ohne dass sich jede Person
anmeldet: Unter Quellen, **Ganze Firma aus …**, hinterlegt der Inhaber einmal den Zugang, sieht danach die Liste der
Postfächer und wählt aus, welche Belegt archiviert, mit allen Ordnern (Vorgabe) oder nur Posteingang und Gesendet. Sie
stehen dann unter Postfächer und werden wie jedes andere abgerufen, nur lesend. Was hier zu Ordnern, Exchange und Outlook
steht, gilt für Microsoft 365; [Google Workspace](#firmenpostfaecher-google) kennt Labels statt Ordner.

- **Alle Ordner:** auch Unterordner, selbst angelegte und solche, in die eine Regel in Outlook Mails verschiebt. Belegt
  liest die Ordnerliste bei jedem Abruf neu, ein neuer Ordner kommt also ohne Klick dazu. Das Postfach bleibt ein
  Eintrag; „Welche Ordner?“ zeigt dem Inhaber, was abgerufen wird, was nicht, und Fehler einzelner Ordner. Ein Fehler in
  einem Ordner hält die übrigen nicht auf.
- **Ausgenommen:** Entwürfe, Papierkorb, Spam, Postausgang, Kalender, Kontakte, Aufgaben und Notizen, je mit
  Unterordnern. Exchange kennzeichnet sie nicht, Belegt erkennt sie am Namen auf der obersten Ebene, in den verbreiteten
  Sprachen. Kennt es einen Namen nicht, ruft es den Ordner ab. Heißt ein selbst angelegter Ordner ganz oben genauso, etwa
  „Notizen“, fehlt er: Schau nach dem ersten Abruf unter „Welche Ordner?“ nach.
- **Verschoben, umbenannt, gelöscht:** Eine verschobene Mail kommt nicht doppelt ins Archiv. Einen umbenannten Ordner holt
  Belegt noch einmal ab und erkennt seine Mails als vorhanden. Ein gelöschter fällt weg, Archiviertes bleibt. Löscht jemand
  eine Mail, bevor Belegt sie abgeholt hat, fehlt sie; das [SMTP-Journal](#smtp-journal) erfasst neue Mails unabhängig davon.
- **Nur Posteingang und Gesendet:** Jeder Ordner wird ein eigener Eintrag, ohne Unterordner; was eine Regel in Outlook
  verschiebt, fehlt. Später lassen sich alle Ordner dazunehmen: Die einzelnen bleiben, solange sie aktiv sind, bei ihrem Eintrag.
- **Zurück auf einzelne Ordner:** Deaktiviere oder entferne unter Postfächer den Eintrag mit allen Ordnern, dann wähl das
  Postfach noch einmal aus, mit „Nur Posteingang und Gesendet“. Schaltest du „alle Ordner“ wieder ein, holt der Eintrag
  nach, was inzwischen in die übrigen Ordner kam.
- **Ordner anderer:** Listet der Server im Postfach auch öffentliche Ordner oder Ordner anderer Personen, ruft Belegt sie
  bei „alle Ordner“ mit ab. Ob Exchange Online das tut, ist nicht geprüft; schau unter „Welche Ordner?“ nach.
- **Online-Archiv:** archiviert Belegt nicht.
- **Gesendet:** Exchange kennzeichnet den Ordner nicht, Belegt erkennt ihn am Namen, etwa „Gesendete Elemente“ oder „Sent
  Items“. Hat ein Postfach mehrere, etwa zusätzlich „Sent“ von einem anderen Mailprogramm, bindet Belegt alle an. Kommt
  später einer dazu, kommt er bei „alle Ordner“ von selbst mit, sonst wähl das Postfach noch einmal aus; schon Angebundenes bleibt.
- **Neu und verschwunden:** Einmal am Tag gleicht Belegt die Liste ab, auch während ein langer Abruf läuft, sofort mit „Jetzt abgleichen“. Neue und
  verschwundene Postfächer meldet es auf der Seite und per [Benachrichtigung](betrieb.md#benachrichtigungen). Archiviert
  wird ein neues erst, wenn du es auswählst. Ein verschwundenes ruft Belegt nicht mehr ab, ein laufender
  Abruf endet mit der nächsten Mail; Archiviertes bleibt.
- **Neue Adresse:** Belegt erkennt ein Postfach an seiner Kennung beim Anbieter. Bekommt es eine andere Adresse, geht der
  Abruf mit ihr weiter, und der Name unter Postfächer folgt.
- **Neu vergebene Adresse:** Bekommt eine andere Person die Adresse eines gelöschten Kontos, steht sie als neues Postfach
  in der Liste, das du eigens auswählst. Das merkt Belegt erst beim nächsten Abgleich, bis dahin kann es unter der
  alten Anbindung Mails der neuen Person abholen, wenn die App ihr Postfach öffnen darf. Klick deshalb nach dem
  Löschen eines Kontos auf „Jetzt abgleichen“, bevor du die Adresse neu vergibst.
- **Fehler:** Kommt Belegt in ein Postfach nicht hinein, steht der Fehler dort, die übrigen laufen weiter.
- **Interne Mails:** Liefert Exchange Kopie und Original mit gleichen Rohdaten, liegt die Mail einmal im Archiv. Weichen
  die Köpfe ab, sind es zwei Dokumente.
- **Was archiviert wird:** die Mail, wie Exchange sie per IMAP liefert, unverändert. Exchange speichert Mails in einem
  eigenen Format; dass das Byte für Byte der Mail beim Versand entspricht, sichert Microsoft nicht zu. Wer das braucht,
  nimmt für neue Mails das [SMTP-Journal](#smtp-journal).
- **Erster Abruf:** Der Worker ruft Postfächer nacheinander ab. Viele große Postfächer zugleich halten die anderen auf;
  binde sie nach und nach an.

Der Zugang gehört dem Inhaber: Nur er richtet ein, wählt aus und sieht die Liste. Das Geheimnis des Zugangs liegt
verschlüsselt in der Datenbank und steht in keiner Antwort, keinem Log und keinem Protokoll. Name und Adresse von
Personen, deren Postfach nicht angebunden ist, stehen nicht im Protokoll.

**Vorher klären**, am besten mit einer Fachperson: Wie geht ihr mit privaten Mails in den Postfächern um, wie
informiert ihr die Beschäftigten, und ist der Betriebsrat zu beteiligen? Belegt entscheidet das nicht.

#### App in Microsoft Entra ID

Lege dafür eine eigene App an, nicht die von oben, damit jede nur ihre Rechte hat:

1. App registrieren, nur für das eigene Verzeichnis, ohne Weiterleitungsadresse.
2. **Anwendungsberechtigungen** (nicht delegierte) hinzufügen: `IMAP.AccessAsApp` (Office 365 Exchange Online) zum
   Abrufen und `User.Read.All` (Microsoft Graph) für die Liste. Mehr braucht Belegt nicht. Danach die
   Administratorzustimmung erteilen.
3. Einen geheimen Clientschlüssel anlegen und den Ablauf notieren. Läuft er ab, scheitert der Abruf; den neuen trägst du
   unter „Firmenzugang ändern“ ein, die Auswahl bleibt.

`IMAP.AccessAsApp` allein öffnet kein Postfach: Exchange lässt die App nur in Postfächer, die du ihr freigibst.
Microsoft nennt dafür nur `FullAccess`, das auch Schreiben erlaubt; Belegt öffnet zum Abrufen nur lesend. Gib deshalb
nur die Postfächer frei, die ins Archiv sollen.

#### Freigabe in Exchange Online

Einmal in PowerShell, als Exchange-Administrator. Die Objekt-ID steht in Entra ID unter **Unternehmensanwendungen**, nicht
unter App-Registrierungen; die beiden sind verschieden.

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

Für ein neues Postfach wiederholst du den Befehl in der Schleife; `$app` holst du mit
`Get-ServicePrincipal -Identity "Belegt"`. IMAP muss am Postfach an sein (`Get-CASMailbox`, Vorgabe an;
sonst `Set-CASMailbox -Identity $p -ImapEnabled $true`). `Remove-MailboxPermission` nimmt die Freigabe zurück. Eine Freigabe kann
eine Weile brauchen, bis sie gilt. Die Liste in Belegt zeigt alle Konten mit Adresse, auch solche ohne Freigabe oder ohne
Postfach; beim Anbinden sagt Belegt, wenn es nicht hineinkommt.

In Belegt trägst du dann Mandant (Verzeichnis-ID oder Domain), Anwendungs-ID, Clientschlüssel und ein freigegebenes
Postfach zum Prüfen ein. Belegt meldet die App an, liest die Liste, öffnet das Postfach und speichert erst dann.
Entfernen lässt sich der Zugang, wenn alle Postfächer daraus entfernt oder deaktiviert sind; ebenso der Wechsel zu einem
anderen Mandanten. Belegt löscht dabei das Geheimnis. Deaktivieren statt Entfernen brauchst du, wenn es zu einem Postfach
schon ein Protokoll der [Aktionen](#nach-dem-abholen) gibt: Es bleibt mit seinem Protokoll in der Liste, lässt sich ohne
den Zugang aber nicht wieder einschalten. Richtest du ihn neu ein, bindest du das Postfach neu an; der neue Eintrag
bekommt eine Nummer hinter dem Namen.

#### Google Workspace { #firmenpostfaecher-google }

Belegt liest die Mails über die Gmail API mit einem Dienstkonto, nur mit Leserechten. Das geht nur mit einer Domain in
Google Workspace, nicht mit privaten Gmail-Konten.

!!! note "Noch nicht mit einer echten Domain erprobt"
    Die Anbindung an Google Workspace ist bisher nur gegen einen nachgebauten Server getestet. Binde zuerst ein einzelnes
    Postfach an und vergleiche die Zahl der Mails, bevor du dich darauf verlässt.

**In Google Cloud**, als Person mit Rechten im Projekt:

1. Ein eigenes Projekt für Belegt anlegen und darin die **Gmail API** und die **Admin SDK API** aktivieren.
2. Ein **Dienstkonto** anlegen, ohne Rolle im Projekt. Notiere seine numerische Client-ID.
3. Schlüssel für Dienstkonten erlauben: Organisationen, die seit Mai 2024 entstanden sind, verbieten sie von Haus aus. Das
   ist der Normalfall, kein Fehler. Unter **Organisationsrichtlinien** nimmt die Administration nur dieses Projekt
   von der Regel `iam.managed.disableServiceAccountKeyCreation` aus (älter: `iam.disableServiceAccountKeyCreation`).
4. Für das Dienstkonto einen **Schlüssel** im Format JSON erstellen.

**In der Admin-Konsole**, als Super Admin: Sicherheit › Zugriffs- und Datenkontrolle › API-Steuerung › Domainweite
Delegierung verwalten › Neu hinzufügen. Trag die Client-ID ein und genau diese zwei Bereiche:

```text
https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/admin.directory.user.readonly
```

**In Belegt**, unter Quellen, Ganze Firma aus Google Workspace: die Schlüsseldatei, ein Konto deiner Domain, das in der
Admin-Konsole Nutzer lesen darf (damit liest Belegt nur die Liste), und eine Adresse zum Prüfen. Lösch die Datei danach.
Eine neue Freigabe kann bis zu 24 Stunden brauchen.

!!! warning "Der Schlüssel öffnet jedes Postfach der Domain"
    Die domainweite Delegierung gilt für alle Konten, nicht nur für die ausgewählten. Belegt ruft nur ab, was du
    anbindest, und kann nichts ändern oder senden; wer den Schlüssel hat, kann aber jede Mail lesen. Heb die Datei
    nirgends auf und lösch den Schlüssel in Google Cloud, wenn du ihn nicht mehr brauchst oder er in falsche Hände kam.

- **Alle Mails:** jede Mail einmal, gleich mit wie vielen Labels, auch archivierte. Ausgenommen sind Spam, Papierkorb,
  Entwürfe und Chats. Holt jemand eine Mail aus dem Spam oder Papierkorb zurück, kommt sie beim nächsten Abruf nach.
- **Nur Posteingang und Gesendet:** Mails, die beim Abruf dieses Label tragen, je Label ein Eintrag. Was ein Filter am
  Posteingang vorbeiführt oder jemand vorher archiviert, fehlt.
- **Keine Aktion nach dem Abholen:** Belegt hat nur Leserechte. Markieren, Verschieben oder Löschen bräuchte
  Schreibrechte auf jedes Postfach der Domain.
- **Dauer:** Google begrenzt die Abfragen je Konto und Minute. Der erste Abruf eines großen Postfachs kann deshalb
  Stunden bis Tage dauern. Nach etwa fünf Minuten kommen die übrigen Postfächer dran, danach geht es genau dort weiter.
  So lange steht am Postfach „Noch nicht fertig“; das ist kein Fehler.
- **Einzelne Mail kommt nicht an:** Gibt Google eine Mail nicht heraus, macht Belegt mit den übrigen weiter. Am Postfach
  und auf der Startseite steht, wie viele fehlen, und jeder Abruf versucht es wieder. Das Postfach gilt trotzdem als
  abgerufen. Scheitern zehn neue in Folge oder kommt wegen Netz oder Server gar nichts an, ist es ein Fehler.
- **Zurücklegen:** Eine archivierte Mail kann Belegt dort nicht wieder ablegen, auch dafür fehlt das Schreibrecht.
- **Täglicher Vergleich:** Belegt fragt sonst nur nach Änderungen und liest einmal am Tag die ganze Liste der Kennungen.
  So fällt auf, was die Änderungen nicht nennen.
- **Was archiviert wird:** die Mail, wie die Gmail API sie als Rohdaten liefert, unverändert. Dass das Byte für Byte der
  Mail beim Versand entspricht, sichert Google nicht zu; wer das braucht, nimmt das [SMTP-Journal](#smtp-journal).
- **Gruppen** sind keine Postfächer und stehen nicht in der Liste.

### Nach dem Abholen

Je Postfach stellst du unter Quellen mit „Aktion ändern“ ein, was mit einer Mail im Postfach geschieht, sobald sie im
Archiv liegt: keine Aktion (Vorgabe), als gelesen markieren, markieren (Flagge, in Gmail ein Stern), in einen Ordner
verschieben oder löschen. Das geht bei IMAP, JMAP, Microsoft 365 und Google gleich, nicht bei [Firmenpostfächern aus Google Workspace](#firmenpostfaecher-google); einstellen darf das nur der
Inhaber. Den Zielordner zum Verschieben wählst du aus den Ordnern des Postfachs, angezeigt mit vollem Pfad (bei JMAP gilt die
Wahl dem Ordner selbst, auch wenn es den Namen mehrfach gibt); einen, den es nicht gibt, nimmt Belegt nicht an.

Die Aktion läuft im Worker nach dem Abruf, und nur für eine Mail, die nachweislich im Archiv liegt: Die Aufnahme ist in
der Datenbank festgeschrieben, die Mail ist im Archiv nicht gelöscht, und vor der Aktion liest Belegt das Original aus
dem Speicher und vergleicht seinen SHA-256. Scheitert das, bleibt die Mail im Postfach unberührt. Eine Mail, die schon vorher im Archiv lag (doppelt), gilt
als archiviert und bekommt die Aktion auch. Bei einem Postfach mit allen Ordnern
gilt die Aktion in jedem abgerufenen Ordner, auch in künftigen, außer im Zielordner selbst. Jede Mail bekommt die Aktion einmal: Ist sie inzwischen weg oder hat der
Server den Ordner neu nummeriert (UIDVALIDITY), entfällt sie, und der nächste Abruf ordnet die Mail neu zu. Einen
Fehler (Zielordner fehlt, Verbindung bricht ab) hält Belegt fest und versucht es höchstens fünfmal, nach 15, 30, 60 und
120 Minuten. Schaltest du die Aktion ab, entfällt, was noch offen war. Jedes Ergebnis steht unter „Protokoll der
Aktionen“ am Postfach, in einem Protokoll, das sich nicht ändern lässt, und im Audit-Log. Eine Mail,
die du aus dem Archiv [zurückgelegt](#zuruecklegen) hast, bekommt keine Aktion mehr, ebenso nichts im Ordner „Aus dem
Archiv“.

**Löschen** musst du beim Einstellen ausdrücklich bestätigen; wer und wann, steht am Postfach und in der
Verfahrensdokumentation. Gelöscht wird frühestens nach einer Wartezeit ab der Archivierung (Vorgabe 24 Stunden, 1 bis
2160), damit eine [Sicherung](betrieb.md#sichern) des Archivs dazwischen liegt, und nur, wenn die Mail im Postfach Byte
für Byte dem Original im Archiv gleicht. Beim ersten Abruf und wenn der Server den Ordner neu nummeriert (UIDVALIDITY)
oder bei JMAP seine Änderungen nicht mehr liefert, holt Belegt alle Mails des Ordners erneut; nach der Wartezeit löscht
es dann jede, die im Archiv liegt, auch solche, die schon lange vor dem Einstellen archiviert waren. Mit [S3 und Object Lock](betrieb.md#dateien-in-s3-mit-object-lock) kannst du
zusätzlich verlangen, dass die Datei im Bucket bis zum Fristende gesperrt ist; das ist sie erst, wenn die Mail
eingeordnet ist. Verschieben in einen Papierkorb (IMAP `\Trash`, JMAP-Rolle `trash` oder Namen wie „Papierkorb“,
„Trash“, „Gelöschte Elemente“) ist Löschen mit Verzögerung, weil er sich von selbst leert; dafür gilt dasselbe wie
beim Löschen. Bei JMAP nimmt Löschen eine Mail, die auch in anderen Ordnern liegt, nur aus dem abgeholten Ordner.
Gmail behandelt Löschen über IMAP nach seinen eigenen Einstellungen (oft nur Archivieren); bei IMAP
ohne UIDPLUS löscht Belegt nicht und verschiebt nur mit MOVE, weil der Server sonst auch andere Mails im Ordner
entfernen würde, die als gelöscht markiert sind; das Protokoll nennt den Fehler.

### Mail ins Postfach zurücklegen { #zuruecklegen }

Jemand hat eine Mail gelöscht, im Archiv liegt sie noch: Auf ihrer Seite legt der Inhaber sie mit **Ins Postfach
zurücklegen** in eines der eingerichteten, aktiven Postfächer, auch bei Microsoft 365 (samt Firmenpostfächern) und
Google. Vorgegeben ist der Ordner „Aus dem Archiv“, den Belegt bei Bedarf anlegt. Belegt verschickt dabei nichts.
Mitarbeiter, Steuerberatung und API-Tokens können es nicht. Postfächer, die Belegt nur lesen darf, stehen nicht zur
Wahl.

- **Was ankommt:** das Original, Byte für Byte, als gelesen und mit dem Datum der Mail. Vorher prüft Belegt seinen
  SHA-256; fehlt es oder passt er nicht, geht nichts ins Postfach. Aus einem [Journalbericht](#journalberichte) kommt
  nur die enthaltene Mail zurück, denn der Bericht nennt auch Blindkopien. Mails aus einer PST sind aus Feldern
  nachgebaut und kommen so zurück.
- **Blindkopien:** Nennt das Original selbst welche (Zeile `Bcc`) oder lässt es sich nicht sicher lesen, warnt der
  Dialog und legt es erst nach deiner Bestätigung ab, unverändert. Wer das Postfach liest, kann sie dann sehen. Die
  Bestätigung steht im Audit-Log.
- **Umgeschrieben:** Exchange speichert Mails in einem eigenen Format und kann die Kopie dabei ändern. Belegt liest sie
  nach dem Ablegen zurück und sagt es dir, wenn es das sicher weiß.
- **Nur einmal:** Liegt die Mail mit gleichem Inhalt schon im Ordner, legt Belegt keine zweite ab, auch wenn der letzte
  Versuch mittendrin abbrach. Verglichen sind Message-ID, Absender, Empfänger, Reply-To, Betreff, Datum, Text, HTML und
  Anhänge; eine andere Mail mit derselben Message-ID zählt nicht. Schreibt der Mailserver mehr um als Kopfzeilen,
  Umbrüche und Zeichensatz, erkennt Belegt seine eigene Kopie nicht, und ein weiterer Klick legt noch eine ab. Wurde
  Belegt selbst dabei beendet, geht der nächste Versuch nach fünf Minuten.
- **JMAP:** Hat der Server die Mail schon in einem anderen Ordner, kommt sie zusätzlich in den gewählten. Lag sie im
  Papierkorb oder Spam, holt Belegt sie dort heraus, sonst nähme das Leeren sie mit.
- **Der Abruf lässt nichts aus:** Er erkennt eine zurückgelegte Mail an ihren Rohdaten wieder und legt kein zweites
  Dokument an, gleich in welchem Ordner sie liegt, auch nicht für die Fassung, die Belegt nach dem Ablegen zurückgelesen
  hat. Ist er nicht sicher, archiviert er lieber doppelt. Das kommt vor, wenn der Mailserver die Mail umschreibt und
  gerade ein Abruf läuft, Belegt dazwischen abstürzt oder der Server nicht sagt, wo die Mail liegt.
- **Sicher vor Aktionen:** Ein Ordner, aus dem Belegt [nach dem Abholen](#nach-dem-abholen) löscht oder verschiebt, ist
  als Ziel gesperrt, ebenso ein Papierkorb. Holt ein Eintrag „alle Ordner“ ab, gilt das für jeden davon außer „Aus dem
  Archiv“ auf der obersten Ebene, groß oder klein geschrieben: Was dort liegt, archiviert Belegt, führt aber nie eine
  Aktion daran aus, auch nicht an Mails, die du selbst hineinlegst. Stellst du eine solche Aktion erst später ein oder schiebst du die Mail selbst in den Posteingang, bekommt
  sie keine Aktion mehr, auch keine schon vorgemerkte (im Protokoll als entfallen). Hat der Mailserver sie verändert,
  erkennt Belegt sie dort an der Message-ID, am Datum zusammen mit Betreff oder Absender. Fehlen
  einer Fassung das Datum und einer die Message-ID, zählen Betreff und Absender zusammen. **Grenze:** Hat er alle diese
  Angaben so verändert, dass keine Regel mehr passt, etwa Message-ID und Datum zugleich, ist sie außerhalb von „Aus dem Archiv“ für Belegt eine neue Mail: Es archiviert sie, und danach greift
  die eingestellte Aktion. Umgekehrt kann eine andere Mail mit solchen gleichen Angaben im Postfach liegen bleiben. Willst
  du die Mail loswerden, lösche sie im Postfach selbst.
- **Protokoll:** Person, Mail, Postfach, Ordner, Zeit und Ergebnis stehen im Audit-Log, auch wenn der Mailserver
  die Mail ablehnt. Scheitert schon die Verbindung oder ist der Ordner gesperrt, ging nichts ins Postfach, und es gibt
  keinen Eintrag. Der Verlauf der Mail nennt jedes Ablegen. In wessen Postfach sie ging, sieht nur der Inhaber: Verlauf,
  Nachweis und [Z3-Export](pruefung.md) nennen es anderen Zugängen und API-Tokens nicht. Ist das
  [Zugriffsprotokoll](zugaenge.md#zugriffsprotokoll) an, steht dort ein Zugriff, ohne das Postfach; lässt er sich nicht
  eintragen, geht nichts ins Postfach.

Lehnt der Mailserver ab, nennt Belegt den Grund, etwa ein volles Postfach oder fehlende Schreibrechte. Die Rechte aus
den Anleitungen oben reichen.

## Regeln

Regeln (Seite Quellen) schlagen eine Art vor, etwa „Mails von `telekom.de` mit PDF sind Belege“. Für einen Anhang
gelten die Merkmale seiner Mail. Eine Regel kann auf Absender,
Domain (auch Subdomains), einen Teil des Betreffs und den Typ eines Anhangs prüfen; alle Bedingungen müssen
zutreffen, die erste passende Regel gewinnt. Eine Regel ohne Bedingung trifft nichts.

Eine Regel kann zusätzlich Tags, einen Korrespondenten, einen Dokumenttyp und Feldwerte vorschlagen
([Ordnung](ordnung.md)), oder nur diese:
Mit „Keine Art, nur Ordnung“ taggt sie, ohne eine Art vorzuschlagen. Was seitdem gelöscht wurde, schlägt sie nicht mehr
vor.

Ein Vorschlag setzt noch keine Frist. „Übernehmen“ setzt Tags, Korrespondent, Dokumenttyp und Feldwerte sofort und
trägt die Art, wenn die Regel eine hat, ins Formular; erst wenn du einordnest, wird das Dokument eingeordnet und
gesperrt. Was ohne Klick geschehen soll, erledigt ein [Workflow](workflows.md).

## Vorschläge

Auf der Seite eines Dokuments im Eingang stehen die Vorschläge in dieser Reihenfolge:

1. [Regel](#regeln): Art und Ordnung nach Absender, Domain, Betreff und Anhang.
2. [Zuordnungsregel](ordnung.md#zuordnungsregeln) an Korrespondenten, Dokumenttypen und Tags.
3. [Gelernt](ordnung.md#gelernte-vorschläge) aus den eigenen Einordnungen; ohne, was Regel und Zuordnungsregel schon
   vorschlagen, denn die hast du selbst festgelegt.
4. E-Rechnung und Import aus Paperless-ngx: Datum, Titel und Korrespondent.
5. [Sprachmodell](#vorschläge-eines-sprachmodells), wenn eingerichtet.

Jeder Vorschlag hat sein eigenes „Übernehmen“; keiner ordnet von selbst ein.

## Suche

Die Suche im Archiv geht über den Volltext: Dateiname, Titel und Korrespondent der Einordnung, der Korrespondent aus
der Liste, bei Mails Absender,
Betreff und Text, bei Anhängen dazu Absender und Betreff ihrer Mail, dazu der Text aus PDFs, Office- und Textdateien
Nummer und Verkäufer einer E-Rechnung, Tags, Dokumenttyp und Textfelder ([Ordnung](ordnung.md)) und Notizen ([Dokument](dokument.md#notizen)). Sie versteht deutsche Wortformen („Rechnungen“ findet „Rechnung“), Wortgruppen in Anführungszeichen
und Ausschlüsse mit Minus. `ASN 123` oder nur `123` findet das Dokument mit dieser Archivnummer.
Nach Absender, Empfänger, Betreff und Anhang einer Mail suchst du mit `von:`, `an:`, `betreff:` und `anhang:ja` oder dem
Filter „Mail“ ([Ordnung](ordnung.md#mails)).

## Outlook-Datendateien (PST, OST)

„Mails importieren“ nimmt auch eine PST oder OST aus Outlook. Die Datei selbst kommt unverändert als eigenes Dokument
ins Archiv; sie ist das Original. Outlook speichert Mails darin nicht als MIME, sondern als Felder; Belegt baut aus
jeder Mail eine .eml mit den Kopfzeilen, wie sie beim Empfang ankamen (sonst aus Absender, Empfängern, Betreff und
Datum), mit Text, HTML und Anhängen, und nimmt sie wie jede andere Mail auf. Termine, Kontakte und Aufgaben übernimmt
Belegt nicht. Lässt sich eine Mail oder ein Ordner darin nicht lesen, kommen die übrigen Mails trotzdem ins Archiv, und
das Ergebnis nennt, wie viele fehlen. Stehen in der Datei mehr Mails, als ihr Ordner angibt, können Reste gelöschter
Mails darunter sein; auch diese übernimmt Belegt nicht und zählt sie mit. Größer als 100 MB darf die Datei nicht sein;
eine größere teilst du in Outlook auf.

Belegt liest die Datei in einem [eigenen Prozess](betrieb.md#kindprozesse). Eine beschädigte Datei hält den Import nicht
auf: Kommt eine halbe Minute lang nichts mehr oder braucht das Lesen mehr als 3 GiB Arbeitsspeicher, bricht Belegt es
ab. Die Mails bis dahin und die Datei selbst sind dann archiviert, und das Ergebnis sagt, dass der Import unvollständig
ist. Wie viele Mails fehlen, weiß Belegt in diesem Fall nicht. Outlook bringt für solche Dateien ein Programm zur
Reparatur mit (`SCANPST.EXE`); die reparierte Datei importierst du danach.

Dieselbe Datei kannst du noch einmal importieren: Mails, die schon im Archiv liegen, erkennt Belegt als doppelt, und was
beim ersten Mal gefehlt hat, kommt dazu. Das lohnt sich für OST-Dateien, die du mit Belegt 0.1.4 oder älter importiert
hast: Aus langen Ordnern hat Belegt damals nur den Anfang gelesen.

## Vorschläge eines Sprachmodells

Mit `KI_URL` und `KI_MODELL` fragt der Worker ein Sprachmodell nach einer Einordnung für jedes Dokument im Eingang: Art,
Tag der Entstehung, Titel, Korrespondent und eine kurze Begründung; gibt es Tags und Dokumenttypen, wählt es passende
davon aus, neue legt es nie an. Für den Korrespondenten bekommt es die Namen der Liste und nimmt deren Schreibweise. Er schickt dafür Dateiname, Mailkopf und Text des
Dokuments an das Modell; deshalb gehört es auf einen eigenen Server, etwa Ollama im selben Netz (in Compose mit
`--profile ki`, dann einmal `docker compose exec ollama ollama pull <Modell>`). Ein Vorschlag ist nur ein Vorschlag: Auf
der Seite des Dokuments übernimmt „Übernehmen“ die Felder ins Formular, eingeordnet wird erst beim Einordnen. Belegt
prüft jede Antwort (nur die bekannten Arten, nur Tage, die es gibt); Anweisungen im Text eines Dokuments ändern daran
nichts. Gefragt wird, sobald der Text gelesen ist; bei `.doc`, `.xls`, `.ppt` und `.rtf` wartet der Worker mit
`VORSCHAU_URL` auf den Text aus der [Ansicht](#ansicht-von-office-dateien), ohne fragt er gleich. Der Vorschlag ist aus
dem Inhalt abgeleitet und geht mit der Löschung mit. Die Verfahrensdokumentation nennt Modell und Server.

## SMTP-Journal

Statt Postfächer abzurufen, kann der Mailserver jede Mail zusätzlich per SMTP an Belegt schicken (Journal, etwa per
Kopie an eine eigene Adresse mit Weiterleitung zu Belegt). Belegt archiviert sie unverändert, so wie sie ankommt. Der
Dienst läuft als eigener Prozess (`bun server/smtp.ts`, in Compose mit `--profile journal`) auf `SMTP_PORT` (2525).

Startet der Container des Journals immer wieder neu, steht der Grund in `docker compose logs smtp`.

Der Mailserver meldet sich mit AUTH an: Benutzername beliebig, Passwort ein API-Token mit dem Recht schreiben. Im
Protokoll steht dann `token:<Name>`, und ein widerrufenes Token wird abgelehnt. `SMTP_EMPFAENGER` beschränkt die
angenommenen Empfänger (mit Komma getrennt). Mit `SMTP_TLS_KEY` und `SMTP_TLS_CERT` bietet Belegt STARTTLS an; ohne geht
die Anmeldung im Klartext, das nur in einem eigenen, geschützten Netz. Eine Mail, die schon im Archiv liegt, nimmt
Belegt an, legt sie aber nicht doppelt ab. Sind Datenbank oder Speicher gerade nicht erreichbar oder reicht der
Arbeitsspeicher nicht, antwortet es mit 451, und der Mailserver versucht es später noch einmal.

### Umschlag und Zustellungen { #umschlag }

Die Kopfzeilen einer Mail nennen nicht jeden Empfänger: Blindkopien (BCC) stehen in der Regel nur im SMTP-Umschlag, den die
Mailserver untereinander austauschen. Zu jeder Zustellung über das Journal speichert Belegt darum Absender und Empfänger
dieses Umschlags mit Zeitpunkt, versiegelt wie die Mail. Kommt dieselbe Mail mit anderem Umschlag noch einmal, bleibt sie
ein Dokument und bekommt eine weitere Zustellung; eine Wiederholung mit gleichem Absender und gleichen Empfängern legt
nichts Neues an. Belegt bestätigt eine Mail erst, wenn auch ihre Zustellung gespeichert ist.

Die Zustellungen stehen auf der Seite der Mail und im [Z3-Export](pruefung.md), aber nur für Inhaber, Steuerberatung und
Prüfer. Dieselben Zugänge finden eine Mail auch über einen Empfänger aus dem Umschlag, mit dem Filter „An“ oder dem
Kürzel `an:` ([Mails suchen](ordnung.md#mails)). Mitarbeiter und API-Tokens sehen und finden diese Empfänger nicht
([Zugänge](zugaenge.md#mitarbeiter)), und die Suche ohne Kürzel findet sie für niemanden.

- Belegt speichert, was dein Mailserver im Umschlag schickt. Leitet er jede Mail an eine feste Archivadresse weiter,
  steht dort nur diese Adresse. Für BCC muss er die Kopie mit den ursprünglichen Empfängern im Umschlag schicken.
- `SMTP_EMPFAENGER` muss dann alle diese Empfänger enthalten oder leer sein: Was nicht in der Liste steht, lehnt Belegt
  ab, und es fehlt in der Zustellung.
- Schreibt ein Mailprogramm eine Zeile `Bcc:` in die Mail selbst, steht sie im Original. Mitarbeiter und API-Tokens
  bekommen ein solches Original nicht, außer der Mitarbeiter ist der Absender ([Zugänge](zugaenge.md#blindkopien)).
- Mails aus Postfächern und Importen haben keine Zustellung, ebenso Mails, die vor dieser Funktion ankamen. Der Umschlag
  lässt sich nicht nachträglich ermitteln.
- Nach der Löschung einer Mail bleiben ihre Zustellungen erhalten, wie der Kopf der Mail.

### Journalberichte von Exchange { #journalberichte }

Exchange schickt ans Journal keine Kopie der Mail, sondern einen Bericht: Im Text stehen Absender und alle Empfänger,
auch BCC und die Mitglieder aufgelöster Verteiler, die Mail selbst hängt unverändert daran
([Microsoft zum Journaling](https://learn.microsoft.com/en-us/exchange/security-and-compliance/journaling/journaling),
[MS-XJRNL](https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-xjrnl/1972c2c4-edcc-467c-a3ee-199ff0a2342d)).
Mit `SMTP_JOURNALBERICHTE=exchange` packt Belegt ihn aus:

- Original im Archiv bleibt der Bericht, Byte für Byte. Absender, Empfänger, Cc, Betreff, Text, Anhänge und Unterhaltung
  kommen aus der enthaltenen Mail; danach suchst du auch.
- Absender und Empfänger aus dem Bericht werden eine Zustellung mit dem Zusatz „laut Journalbericht“, neben der aus dem
  SMTP-Umschlag. Für sie gilt dieselbe Sichtbarkeit wie oben. Von einem aufgelösten Verteiler speichert Belegt die
  Mitglieder; seine Adresse steht im Original.
- Weil der Bericht BCC nennt, laden Mitarbeiter und API-Tokens statt des Originals die enthaltene Mail herunter. Ein
  [Link zum Teilen](teilen.md), das [Öffnen mit einer anderen App](schnittstelle.md#öffnen-mit-einer-anderen-app) und die
  Workflow-Aktion [senden](workflows.md#original-an-adresse-senden) geben einen Bericht nicht heraus.

**Schalte das nur ein, wenn das Journal ausschließlich von Exchange kommt.** Die Kopfzeile, an der ein Bericht zu erkennen
ist (`X-MS-Journal-Report`), kann jeder in eine Mail schreiben. Von Exchange kommt eine solche Mail wieder in einem Bericht
an, und Belegt packt nur den äußeren aus. Ein anderer Mailserver reicht sie unverpackt weiter; dann könnte ein Fremder
Absender und Empfänger erfinden. Ohne den Schalter archiviert Belegt Berichte wie gewöhnliche Mails und schreibt einen
Hinweis ins Log. **Ihr Text mit allen Empfängern ist dann für jeden zu sehen, der die Mail sieht**, und die Suche findet
ihn. Kommt dein Journal von Exchange, setze den Schalter also vor der ersten Mail.

**Nur Exchange darf an die Journaladresse schreiben.** Steht ein Mailserver zwischen Exchange und Belegt, stelle ihn so
ein, dass er an diese Adresse nur Mails von deinem Exchange annimmt. Sonst kann dort jemand einen erfundenen Bericht
einliefern, und Belegt kann ihn nicht von einem echten unterscheiden. Halte die Adresse außerdem geheim, und gib das
API-Token des Journals nur diesem Server.

- Fehlt im Bericht etwas, ist eine Empfängerzeile keine Adresse, passt die Message-ID nicht zur enthaltenen Mail oder
  lässt sich die enthaltene Mail nicht zerlegen, archiviert Belegt ihn als Original ohne Text und Anhänge und schreibt
  einen Fehler ins Log. Mitarbeiter und Tokens bekommen auch dann den Bericht nicht.
- Berichte, die schon im Archiv liegen oder über ein Postfach (IMAP, Microsoft 365) und Importe kommen, packt Belegt nicht
  aus. Das gilt auch, wenn derselbe Bericht mit Schalter noch einmal kommt: Er bleibt eine gewöhnliche Mail mit allen
  Empfängern im Text, und im Log steht ein Hinweis mit der ID des Dokuments. Rufe ein Journalpostfach deshalb nicht als
  Postfach ab, wenn Mitarbeiter Mails sehen.
- Nach der [Löschung](fristen.md) gibt Belegt weder den Bericht noch die enthaltene Mail oder ihren Text heraus; Kopf und
  Zustellungen bleiben als Nachweis.
- Teilt Exchange die Zustellung einer Mail auf, kommen mehrere Berichte. Jeder ist ein eigenes Dokument; die Unterhaltung
  verbindet sie.
- Belegt verlangt am Journal eine [Anmeldung](#smtp-journal). Ob Exchange Online sich so anmelden kann, ist nicht geprüft;
  sonst brauchst du einen Mailserver dazwischen, der die Berichte unverändert weitergibt.
- Geprüft ist das Auspacken mit Berichten, die nach der Beschreibung von Microsoft nachgebaut sind, nicht mit einem echten.

## Text und E-Rechnungen

Kurz nach dem Eingang liest der Worker jedes PDF und XML: den Text eines PDFs für die Suche und die Kopfdaten einer
E-Rechnung nach EN 16931, als XRechnung (UBL oder CII) oder eingebettet in ein PDF (ZUGFeRD, Factur-X). Auf der Seite
des Dokuments stehen dann Nummer, Datum, Verkäufer, Käufer und Gesamtbetrag (BT-1, BT-2, BT-27, BT-44, BT-112). Beim
Einordnen übernimmt „Übernehmen“ Datum, „Rechnung <Nummer>“ als Titel und den Verkäufer; die Art kommt aus einer
passenden Regel, sonst „Buchungsbeleg“. Maßgeblich bleibt das Original. Mit dem [Prüfdienst](betrieb.md#erechnung-pruefen)
prüft der Worker danach jede E-Rechnung mit dem Validator der KoSIT gegen XRechnung oder EN 16931; die Seite des
Dokuments zeigt „Gültig“ oder „Ungültig“ mit den ersten Fehlern und Warnungen (Regel und Text), und der Filter
„E-Rechnung ungültig“ im Archiv sammelt die abgelehnten. Das Ergebnis ist abgeleitet wie der Text und geht mit der
bestätigten Löschung. Ohne den Dienst prüft Belegt nichts.
Bilder (JPEG, PNG, WebP) und PDFs ohne Textebene gehen durch die Texterkennung (Tesseract, Deutsch und Englisch);
die Seite des Dokuments sagt dann „aus der Texterkennung“, und es gibt ein [durchsuchbares
PDF](dokument.md#durchsuchbares-pdf). HEIC liest sie nicht. Von einem PDF liest sie die ersten 50 Seiten; eine Seite
über 50 Millionen Bildpunkte mit 300 dpi (etwa größer als A1) lehnt sie ab, bevor sie gerastert wird.

Aus Word, Excel und PowerPoint (`.docx`, `.xlsx`, `.pptx`) und OpenDocument (`.odt`, `.ods`, `.odp`) kommt der Text
von Absätzen, Kopf- und Fußzeilen, Zellen, Folien und Notizen, aus reinen Textdateien (`.txt`, `.csv`, `.md`, UTF-8)
der ganze Inhalt. Den Typ erkennt Belegt am Inhalt, nicht an der Endung. Dokumente, die vorher als unbekannte Datei
eingegangen sind, liest der Worker nach. Den Text der alten Formate `.doc`, `.xls`, `.ppt` und `.rtf` gibt es nur mit
der Ansicht.

## Ansicht von Office-Dateien

PDFs zeigt Belegt als Seitenbilder ([Vorschau](dokument.md#vorschau)), Bilder der Browser selbst. Für Word, Excel, PowerPoint, OpenDocument und RTF erzeugt der Worker mit
`VORSCHAU_URL` eine Ansicht als PDF ([`betrieb.md`](betrieb.md#ansicht-für-office-dateien)), die auf der Seite des
Dokuments steht. Sie ist aus dem Original abgeleitet und als solche gekennzeichnet; maßgeblich bleibt das Original, das
„Original herunterladen“ unverändert ausliefert. Mit der Löschung geht die Ansicht mit. Ohne Vorschau-Dienst lassen
sich diese Dateien nur herunterladen.
