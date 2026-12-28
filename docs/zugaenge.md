---
title: "Zugänge und Mitarbeiter"
description: >-
  Wer auf Belegt zugreift: Inhaber, Steuerberatung, Prüfer und Mitarbeiter mit Sichtbereich nach Tags, Dokumenttypen, Korrespondenten und eigenen Mails.
---

# Zugänge

Unter **Zugänge** lädt der Inhaber weitere Personen ein; der Link gilt 72 Stunden und einmal. Jeder Zugang hat eine
Rolle:

| Rolle | Sieht | Darf |
| --- | --- | --- |
| Inhaber | alles | alles; genau einer, das erste Konto |
| Steuerberatung | alles | lesen, Löschungen als zweite Person bestätigen, Notizen |
| Prüfer | Dokumente seines Zeitraums ([Prüfung](pruefung.md#prüferzugang-z1)) | lesen, Z3-Export, Prüfung |
| Mitarbeiter | Dokumente seines Sichtbereichs | lesen; mit dem Recht „bearbeiten“ auch aufnehmen und ordnen |

Bei jedem Konto außer dem Inhaber steht **Entziehen**: Seine Sitzungen enden, anmelden kann er sich nicht mehr, im
Protokoll und in der [Verfahrensdokumentation](verfahrensdoku.md) bleibt er mit dem Tag des Entzugs stehen.


Die Sicht ist eine Bedingung in derselben Datenbankabfrage wie die Liste, keine Auswertung je Dokument danach. Ein
Mitarbeiter wartet deshalb auf seine Liste kaum länger als der Inhaber; `server/access/visibility-performance.test.ts` misst
das bei einigen hundert Dokumenten.

## Zwei-Faktor { #zwei-faktor }

Unter **Konto** (unten in der Seitenleiste) richtet jede Person ihren zweiten Faktor selbst ein:

- **Authenticator-App (TOTP)**: Passwort eingeben, den QR-Code scannen (Belegt erzeugt ihn selbst) und mit einem Code
  bestätigen. Danach zeigt Belegt zehn Backup-Codes einmal an, zum Herunterladen als Textdatei; jeder gilt einmal, wenn
  die App fehlt. Neue Backup-Codes und Entfernen verlangen das Passwort.
- **Passkey**: mit Namen hinzufügen (Fingerabdruck, Gesicht, Sicherheitsschlüssel), umbenennen, entfernen.

Bei der Anmeldung fragt Belegt nach dem Passwort den Code aus der App oder einen Backup-Code; „Passkey verwenden“
meldet ohne Passwort an. Wer Passkeys, aber kein TOTP hat, meldet sich nur mit dem Passkey an. Je Anmeldung gelten fünf
Codes, je Adresse fünf in der Minute; nach zehn falschen ist der zweite Faktor 15 Minuten gesperrt.

Unter **Zugänge → Zwei-Faktor-Anmeldung** legt der Inhaber fest, für welche Rollen ein zweiter Faktor Pflicht ist. Wer
dann keinen hat, sieht nach der Anmeldung nur die Einrichtung, bis TOTP oder ein Passkey eingerichtet ist; alle anderen
Aufrufe lehnt der Server ab. Wer sich über den OIDC-Anbieter anmeldet ([Einbetten](einbetten.md)), braucht keinen
eigenen zweiten Faktor; dafür ist der Anbieter zuständig.

Hat jemand Telefon und Backup-Codes verloren, setzt der Inhaber unter **Zugänge** seinen zweiten Faktor zurück: TOTP,
Backup-Codes und Passkeys sind weg, die Sitzungen enden, im Protokoll steht der Inhaber. Seinen eigenen setzt er mit
einem Backup-Code zurück, im Notfall mit dem Eigentümerzugang der Datenbank auf dem Server:

```sh
docker compose exec server bun server/access/emergency-two-factor.ts inhaber@firma.de
```

Das Skript läuft nur mit `MIGRATION_DATABASE_URL` ([getrennte Rollen](betrieb.md#getrennte-datenbankrollen)) und steht
als `system:notfall` im Protokoll. TOTP-Geheimnis und Backup-Codes speichert Belegt verschlüsselt mit
`BETTER_AUTH_SECRET` und nie im Protokoll; von einem Passkey nur den öffentlichen Schlüssel. Die
[Verfahrensdokumentation](verfahrensdoku.md) nennt je Zugang den zweiten Faktor und die Pflicht.

## Passwort vergessen { #passwort-vergessen }

Belegt schickt den Link nicht selbst; das Passwort einer Person setzt der Inhaber zurück. Unter **Zugänge** steht bei
jedem anderen Konto **Passwort zurücksetzen**. Nach der Rückfrage zeigt Belegt einen Link einmal an, den du der Person
auf einem Weg deiner Wahl schickst. Er gilt 24 Stunden und einmal; ein neuer Link macht offene alte ungültig. Mit dem
Link wählt die Person ihr neues Passwort selbst (mindestens 12 Zeichen). Danach enden alle ihre Sitzungen, das alte
Passwort gilt nicht mehr, und ihr zweiter Faktor bleibt, wie er ist. Im Protokoll steht, wer den Link ausgestellt hat;
gespeichert ist nur der Hash des Tokens. Für entzogene Zugänge und Konten ohne Passwort (nur über den OIDC-Anbieter)
gibt es keinen Link.

Das eigene Passwort setzt der Inhaber nicht in der Oberfläche zurück, sondern mit dem Eigentümerzugang der Datenbank
auf dem Server:

```sh
docker compose exec server bun server/access/emergency-password.ts inhaber@firma.de
```

Das Skript läuft nur mit `MIGRATION_DATABASE_URL` ([getrennte Rollen](betrieb.md#getrennte-datenbankrollen)), baut den
Link aus `BETTER_AUTH_URL`, gibt ihn einmal auf der Konsole aus und steht als `system:notfall` im Protokoll.

## Mitarbeiter { #mitarbeiter }

Für Mitarbeiter wählst du beim Einladen ein Recht und einen Sichtbereich; beides lässt sich später mit
**Sichtbereich ändern** anpassen und gilt sofort. Jede Änderung steht mit dir als Akteur im Protokoll.

Der Sichtbereich besteht aus erlaubten Tags, Dokumenttypen und Korrespondenten, dazu [Mailadressen](#eigene-mails)
([Tags und Felder](ordnung.md)). Innerhalb einer Art genügt einer davon, zwischen den Arten müssen alle passen; eine Art ohne
Auswahl schränkt nicht ein. Dazu kommen:

- **Ausgeschlossene Tags**: Ein Dokument mit einem davon sieht der Mitarbeiter nie, auch wenn es sonst passt, und auch
  keine Mail, in der es steckt, selbst wenn es an einer Mail hängt, die ihrerseits angehängt ist. Löschst
  du einen solchen Tag, verlieren seine Dokumente ihn, und der Mitarbeiter sieht sie, wenn sie sonst passen; beim
  Löschen weist Belegt darauf hin.
- **Auch Dokumente ohne Tag, Typ und Korrespondent**: etwa damit er den Eingang mit abarbeitet.

Beispiele:

| Gewünscht | Sichtbereich |
| --- | --- |
| alles außer Personalunterlagen | ausgeschlossener Tag „Personal“, sonst nichts gewählt |
| Eingangsrechnungen von Projekt X | Dokumenttyp „Eingangsrechnung“ und Tag „Projekt X“ |
| Rechnungen der Stadtwerke und der Telekom | Korrespondenten „Stadtwerke“ und „Telekom“ |
| nur die eigenen Mails | Mailadresse `mia@example.org` und „Nur diese Mails zeigen“ |
| Projekt X und die eigenen Mails | Tag „Projekt X“ und Mailadresse `mia@example.org` |

### Eigene Mails { #eigene-mails }

Unter **Eigene Mails** trägst du eine oder mehrere Mailadressen ein, auch gemeinsame wie `info@example.org`,
höchstens 50. Der Mitarbeiter sieht dann Mails, in denen eine davon als Absender, „An“ oder „Cc“ steht, samt ihren Anhängen. Die
Adresse seines Kontos schlägt Belegt beim Ändern vor; sie gilt erst, wenn du sie übernimmst. Nur der Inhaber ändert die
Adressen, und jede Änderung steht im Protokoll.

- **Zusätzlich oder nur**: Die Mails kommen zum übrigen Sichtbereich dazu. Ein leerer Sichtbereich zeigt aber schon alle
  Dokumente. Soll der Mitarbeiter nur seine Mails sehen, schalte **Nur diese Mails zeigen** ein. Dann sieht er außer ihnen
  nur, was er selbst hochlädt, bis es einen Tag, Typ oder Korrespondenten bekommt, und von Tags, Typen und Korrespondenten nur die an seinen
  Dokumenten.
- **Ausgeschlossene Tags gehen vor**: Trägt die Mail oder einer ihrer Anhänge einen davon, sieht er sie nicht, auch nicht
  ihre übrigen Anhänge.
- **Gemeinsame Anhänge**: Hängt eine Datei auch an einer fremden Mail, sieht er die Datei, aber nicht die fremde Mail. Ist
  eine archivierte Mail selbst an eine eigene angehängt (Weiterleitung als Anhang), sieht er auch sie. Die Datei gibt es im
  Archiv nur einmal, deshalb sieht er an ihr auch Notizen, Tags und Verlauf, die von anderen stammen, und ordnet sie mit dem
  Recht **bearbeiten** für alle.
- **Ganze Adresse**: Groß- und Kleinschreibung zählt nicht, Teile einer Adresse oder `*` gehen nicht.
- **Blindkopien zählen nicht**: Wer nur im [Umschlag](eingang.md#umschlag) steht (BCC), sieht die Mail nicht, denn Umschläge
  sieht ein Mitarbeiter nie. Bei Mails, zu denen Belegt „Cc“ nicht erfasst hat, zählen nur Absender und „An“.

**Absender lassen sich fälschen.** Belegt vergleicht, was in den Kopfzeilen steht. Kommt eine Mail von außen mit der Adresse
des Mitarbeiters als Absender, sieht er sie wie eine eigene.

### Blindkopien im Original { #blindkopien }

Eine Mail aus dem Ordner „Gesendet“ kann im Kopf eine Zeile `Bcc` haben. Inhaber, Steuerberatung und Prüfer laden ein solches
Original wie jedes andere. Mitarbeiter sehen die Mail, bekommen die Datei aber nur, wenn die Mail von einer ihrer
eingetragenen Mailadressen kommt; sonst antwortet Belegt mit einem Hinweis (`403`). API-Tokens bekommen sie nie, und über
[Links](teilen.md), „Öffnen mit …“ und [Workflows](workflows.md#original-an-adresse-senden) geht sie nicht an Dritte, auch
nicht für den Inhaber. Im ZIP steht sie in `nicht-enthalten.txt`.

- Belegt liest die Zeile bei jedem Zugriff aus dem Original, die Regel gilt also auch für Mails, die schon im Archiv liegen.
  Eine Zeile, die niemanden nennt, zählt nicht: leer oder `undisclosed-recipients:;`. `Resent-Bcc` zählt wie `Bcc`; dort ist
  Absender, wer die Mail weitergeschickt hat.
- Sie gilt ebenso für eine Mail, die an einer anderen hängt, für die äußere Mail und für eine `.eml`, die als Datei
  hochgeladen wurde. Lässt sich eine Mail nicht sicher lesen, gibt Belegt sie wie eine mit Blindkopien nicht heraus, etwa wenn vor dem
  Kopf eine Leerzeile steht oder er länger ist als 1 MiB. Eine Textdatei, die nur zufällig mit `From:` und `To:` beginnt,
  bleibt frei.
- Im Text für Anzeige, Suche, Ausschnitt, Vorschläge, Workflows, API und MCP stehen die Zeilen nicht, auch nicht für den
  Inhaber und auch nicht aus einer Mail, die direkt im Text einer anderen weitergeleitet ist. Bei älteren Mails, die nur
  HTML enthalten, kann die Adresse noch im Text stehen, weil dort die Zeilen fehlen.
  Umgekehrt kann eine von Hand geschriebene Zeile „Bcc: …“ in Anzeige oder Suche fehlen: in hochgeladenen `.eml` jede am
  Zeilenanfang, sonst nur zwischen zwei langen Strichlinien, wie sie weitergeleitete Mails haben. Im Original steht sie.
- Legt der Inhaber eine solche Mail in ein Postfach zurück, muss er das [eigens bestätigen](eingang.md#zuruecklegen), denn
  dort sieht die Blindkopien, wer das Postfach liest.
- Dateien, die Belegt nicht als Mail liest, prüft es nicht: Outlook-Dateien (`.msg`) und Archive wie ZIP oder MBOX.

Ein Dokument außerhalb gibt es für den Mitarbeiter nicht: Er findet es weder in Liste, Suche und Startseite noch über
seine Adresse (`404`), Zahlen bei Tags, Typen und Korrespondenten zählen nur seine Dokumente, ähnliche Dokumente,
Ableitungen und Mails zeigen nur, was in seinem Sichtbereich liegt. Von Tags, Typen und Korrespondenten sieht er die
erlaubten, oder alle außer den ausgeschlossenen Tags, wenn für die Art nichts gewählt ist; Vorschläge nennen nur diese. Eine
[Regel](eingang.md#regeln) schlägt ihm zu einem Anhang nur etwas vor, wenn er auch dessen Mail sieht; Titel und Begründung
des Sprachmodells ebenso.

Mail und Anhänge gibt es nur gemeinsam: Die Datei einer Mail (`.eml`) enthält ihre Anhänge, deshalb sieht er eine Mail
nur, wenn auch alles darin in seinem Sichtbereich liegt, über alle Ebenen: jeder Anhang, auch ein schon
[vorhandenes Dokument](eingang.md#doppelte-dateien), und was in einer angehängten Mail steckt. Bei
[eigenen Mails](#eigene-mails) genügt die Mailadresse. Einen sichtbaren Anhang einer Mail außerhalb findet die
Suche nur über seinen eigenen Text, nicht über Absender und Betreff der Mail. Für Prüfer gilt dasselbe mit ihrem
Zeitraum.

Mit dem Recht **lesen** öffnet und lädt er Dokumente herunter und liest Notizen. Mit **bearbeiten** nimmt er
zusätzlich Dokumente auf, ordnet sie ein, setzt Tags, Typ, Korrespondent und Felder (auch für mehrere zugleich) und
schreibt Notizen. Eine Änderung, nach der das Dokument außerhalb seines Sichtbereichs läge, lehnt Belegt ab und ändert
nichts; das darf nur der Inhaber. Ebenso, wenn er danach eine Mail sähe, die er bisher nicht sieht, weil ihr Anhang nun in
seinen Sichtbereich fiele. Einen Korrespondenten setzt er nur aus seiner Liste; den, den das Dokument schon hat, darf er stehen
lassen. Was er selbst hochlädt, sieht er, bis es einen Tag, Typ oder Korrespondenten bekommt; danach gilt sein
Sichtbereich wie für alle anderen Dokumente. Lädt er eine Datei hoch, die schon im Archiv liegt, erfährt er bei einem Dokument
außerhalb seines Sichtbereichs nur, dass sie vorliegt, ohne Archivnummer.

Nie: Löschung beantragen oder bestätigen, Aufbewahrung verlängern, Sperren, Fristen, Prüfung, Z3-Export, Seiten
bearbeiten, teilen per Link, „Öffnen mit …“, Mails importieren oder ins Postfach zurücklegen, Tags und andere Listen anlegen oder ändern, Regeln,
Workflows, Quellen, Import aus Paperless-ngx, Einstellungen, Zugänge, API-Tokens, Webhooks und MCP. Auch die Empfänger
aus dem [Umschlag einer Mail](eingang.md#umschlag) sieht und findet er nie, denn dort stehen Blindkopien (BCC); Cc sieht er. Statt eines [Journalberichts von Exchange](eingang.md#journalberichte) lädt er die enthaltene Mail herunter, und für Originale mit einer Zeile `Bcc` gilt [eine eigene Regel](#blindkopien). Das eigene Konto
(zweiter Faktor) pflegt jede Rolle. API-Tokens gehören dem Inhaber und sehen alle Dokumente, finden und sehen aber ebenfalls keine Umschlagempfänger: Wer die
Ausgabe des Programms dahinter liest, weiß Belegt nicht. Mitarbeiter bekommen keine Tokens.

## Ganze Mailarchive { #mailarchive }

Eine Outlook-Datei (PST, OST) oder MBOX-Datei, die als Dokument im Archiv liegt, enthält Mails vieler Personen und Jahre. Sie
und eine Mail, an der eine solche Datei hängt, sehen nur Zugänge ohne Einschränkung: Inhaber, Steuerberatung und API-Tokens,
nicht Prüfer mit Zeitraum und nicht Mitarbeiter, deren Sichtbereich etwas ausschließt. Die einzelnen Mails daraus sieht jeder wie sonst nach seiner Sicht, sobald
der Inhaber sie [importiert](eingang.md) hat. Braucht jemand die ganze Datei, gibt der Inhaber sie heraus. Lädt ein
solcher Mitarbeiter eine hoch, nimmt Belegt sie nicht auf und sagt ihm das. Belegt erkennt beide am
Inhalt, dazu an der Endung (`.pst`, `.ost`, `.mbox`), auch am Namen, unter dem eine Mail sie anhängt. Für Dateien, die schon
länger im Archiv liegen, zählt nur der Name. In andere Dateien schaut Belegt dafür nicht hinein, etwa in ein ZIP oder in eine
Mail, die als Datei (`.eml`) an einer anderen hängt; solche Dokumente schließt du mit einem ausgeschlossenen Tag aus.

## Zugriffsprotokoll { #zugriffsprotokoll }

Das Protokoll im Audit-Log enthält nur Änderungen. Wer ein Dokument öffnet oder herunterlädt, hält Belegt erst fest, wenn
der Inhaber es unter **Zugänge › Zugriffsprotokoll** einschaltet. Vorgabe ist aus.

**Vorher klären**, am besten mit einer Fachperson für Datenschutz oder Arbeitsrecht; Belegt gibt darauf keine Antwort:

- auf welcher Rechtsgrundlage und zu welchem Zweck das Protokoll geführt wird, denn es enthält personenbezogene Daten,
- ob ein Betriebsrat zu beteiligen ist und wie die Beschäftigten informiert werden,
- wie lange die Einträge nötig sind. Belegt schlägt 30 Tage vor, möglich sind 1 bis 3650.

Ein Eintrag nennt Person oder API-Token oder Workflow, Dokument, Zeitpunkt und Art, sonst nichts: keine IP-Adresse, kein
Gerät, keinen Suchbegriff. Gespeichert sind nur Verweise, keine Namen. Das Protokoll sieht nur der Inhaber, die letzten Einträge am
Dokument unter **Verlauf** und alle unter **Zugänge › Zugriffe ansehen**, mit Filter nach Person und Zeitraum. Alle anderen
Personen sehen auf jeder Seite, dass und wie lange protokolliert wird, also auch vor dem ersten Dokument.

| Zugriff | Eintrag |
| --- | --- |
| Dokument, Mail, Text, Notizen, Verlauf, Nachweis oder Vorschau öffnen, auch einzelne Seiten, die Suche im Dokument und Vorschläge zum Einordnen; Tags, Dokumenttyp, Korrespondent oder eigene Felder setzen, denn die Antwort nennt alle Werte | „Geöffnet“, einer in zehn Minuten je Person und Dokument |
| Original, enthaltene Mail, durchsuchbares PDF, Ansicht als PDF | einer je Download |
| [ZIP](ordnung.md#zip) | einer je Dokument, dessen Datei darin liegt |
| [Z3-Export](pruefung.md) | einer je Dokument, dessen Datei darin liegt oder dessen Mail, Zustellung oder eigene Felder in den Tabellen stehen. `protokoll.csv` enthält auch Mails, deren Dokument nicht im Zeitraum liegt |
| [„Öffnen mit …“](schnittstelle.md#öffnen-mit-einer-anderen-app) | einer beim Anlegen des Links, denn danach ist die Person nicht mehr bekannt |
| Mail [ins Postfach zurücklegen](eingang.md#zuruecklegen) | „Zum Zurücklegen an ein Postfach gesendet“, einer je Versuch, bei dem die Mail an den Mailserver geht, auch wenn er sie ablehnt. Lag sie schon im Ordner oder scheitert die Verbindung vorher, keiner. In welches Postfach, steht nur im Audit-Log |
| API-Token | wie eine Person, unter dem Namen des Tokens |
| [MCP](schnittstelle.md#ki-assistenten-mcp) | „Über MCP gelesen“, einer in zehn Minuten je Token und Dokument, auch wenn `dokument_ordnen` die Werte zurückgibt |
| [Workflow](workflows.md#original-an-adresse-senden), der das Original sendet | einer je Weitergabe, auch wenn sie erst beim zweiten Versuch gelingt. „Senden versucht, noch ohne Antwort des Empfängers“ heißt: Belegt weiß nicht, ob das Original ankam |

- **Zehn Minuten**: Eine Seite lädt Angaben, Mail, Text und Verlauf einzeln und beim Zurückkehren in den Tab noch einmal.
  Auch jede Seite der Vorschau ist eine Anfrage. Das ist ein Öffnen, nicht acht. Die Zeit zählt ab dem ersten Eintrag; danach ist es ein neues Öffnen.
- **Kein Eintrag**: abgelehnte Anfragen (`403`, `404`), Originale, die Belegt [nicht herausgibt](#blindkopien), auch im ZIP, Listen,
  die Suche im Archiv samt Ausschnitt und Vorschaubilder. Abrufe [geteilter Links](teilen.md) stehen ohnehin im Audit-Log.
- **Ohne Eintrag keine Datei**: Lässt sich ein Zugriff nicht eintragen, gibt Belegt nichts heraus und antwortet mit `503`;
  ein ZIP bricht ab, eine Mail geht nicht ins Postfach, ein Workflow versucht es später noch einmal. Der Z3-Export trägt alles ein, was in den Tabellen steht, bevor
  er das erste Byte sendet, und antwortet sonst ebenfalls mit `503`; bei den Dateien danach trägt er jede einzeln ein und bricht
  notfalls ab. Wer einen Export abbricht, hat deshalb womöglich Einträge zu Mails, die nicht mehr ankamen, aber nie Inhalt ohne
  Eintrag. Beim Setzen von Tags und Feldern ist die Änderung trotz `503` gespeichert; das sagt
  die Meldung (`code`: `saved_not_logged`), und sie steht im Audit-Log.
  Ist die ganze Datenbank nur lesbar, etwa weil der Speicher voll ist, gibt Belegt bei eingeschaltetem Protokoll keine
  Dokumente heraus, und ausschalten lässt es sich dann auch nicht: Zuerst muss die Datenbank wieder schreiben können.
- **Löschen**: Der Worker löscht jeden Eintrag nach der Frist, auch wenn das Protokoll inzwischen aus ist. Eine kürzere Frist
  löscht Älteres gleich beim Speichern, eine längere auch für vorhandene Einträge. Das Protokoll steht in einer eigenen Tabelle neben der Hash-Kette, die
  Kette bleibt beim Löschen gültig.
- **Sicherungen**: Der [Backup-Container](betrieb.md#sichern) lässt die Einträge weg, denn er hebt Stände bis zu elf Jahre auf.
  Nach dem Wiederherstellen ist das Protokoll deshalb leer; ob es an ist und mit welcher Frist, kommt aus der Sicherung.
  Andere Kopien der Datenbank enthalten die Einträge und können sie länger behalten als die Frist: ein eigenes `pg_dump` ohne
  `--exclude-table-data=public.zugriffe`, `pg_basebackup`, ein WAL-Archiv, eine Kopie oder ein Snapshot des Volumes oder der
  ganzen Maschine. Wähle deren Aufbewahrung entsprechend.
- **Sprachmodell**: Ist eines [eingerichtet](eingang.md#vorschläge-eines-sprachmodells) (`KI_URL`), schickt der Worker ihm den Text neuer
  Dokumente. Das steht nicht im Zugriffsprotokoll, denn keine Person und kein API-Token greift zu; Modell und Server nennt
  die Verfahrensdokumentation.
- **Gelöschte Dokumente, entzogene Zugänge**: Ihre Einträge bleiben bis zum Ende der Frist, sonst ließe sich mit dem Löschen
  oder Entziehen auch die Spur entfernen. Danach sind sie weg.
- **Im Audit-Log** steht mit Person, wer das Protokoll ein- oder ausgeschaltet und welche Frist gewählt hat. Ob und wie lange
  Belegt protokolliert, nennt auch die [Verfahrensdokumentation](verfahrensdoku.md).

## Wie Belegt das durchsetzt

Welche Dokumente ein Zugang sieht, entscheidet eine Stelle (`server/access/document-visibility.ts`), für den Zeitraum des Prüfers
und den Sichtbereich des Mitarbeiters: Liste, Suche, Zahlen und alle anderen Abfragen nehmen ihre Bedingung, und vor
jedem Aufruf unter `/api/dokumente/:id/…` prüft die Anmeldung das Dokument. Was ein Mitarbeiter überhaupt aufrufen
darf, steht in einer Liste (`server/access/employee-permissions.ts`); alles andere lehnt der Server ab. Ein Test führt jede
Route der Schnittstelle auf und prüft jede mit einem Dokument außerhalb des Sichtbereichs, eine neue Route fällt dort
auf, bis sie eingeordnet ist.

Mit 60.000 Dokumenten brauchen Startseite und Tags eines Mitarbeiters mit Mailadressen rund eine Sekunde länger, weil
Postgres die Abfrage erst übersetzt (JIT); die Liste läuft ohne. Wen das stört, der schaltet es für die Datenbank ab: `ALTER DATABASE belegt SET jit = off;`
