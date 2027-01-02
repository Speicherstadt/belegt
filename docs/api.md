---
title: "REST-API: Endpunkte, Rechte, Antworten"
description: >-
  Alle HTTP-Aufrufe von Belegt nach Bereichen: Anmeldung, API-Token, Dokumente hochladen und suchen, Postfächer, Fristen und Z3-Export.
---

# REST-API

Alles unter `/api`. Programme melden sich mit einem API-Token an. Die [OpenAPI-Beschreibung](#openapi) liefert Belegt
unter `GET /api/openapi.json`.

## Erste Schritte

1. Leg als Inhaber unter **Quellen › Schnittstelle** ein Token an. Gespeichert ist nur der Hash.
2. Schick es als `Authorization: Bearer belegt_…` mit.
3. Rufe etwa `GET /api/dokumente` auf.

| Recht | Das Token darf |
| --- | --- |
| `lesen` | Dokumente, Tags, Typen, Korrespondenten, Felder und die Fristvorschau lesen |
| `schreiben` | zusätzlich Dokumente und Mails aufnehmen, einordnen, ordnen, Notizen schreiben |

- **Lesbare Dokumentaufrufe:** `GET /api/dokumente` und darunter `/:id`, `/:id/datei`, `/:id/mail`, `/:id/enthaltene-mail`, `/:id/verlauf`, `/:id/vorschaubild`, `/:id/archivfassung`, `/:id/ableitungen`, `/:id/aehnliche`, `/:id/notizen`; dazu `GET /api/fristen/vorschau` und `POST /api/mails/vorhanden`.
- **MCP:** `POST /api/mcp` steht jedem Token offen, mit den Werkzeugen seines Rechts.
- **Sonst `403`;** ein widerrufenes oder falsches Token `401`. Im Audit-Log steht `token:<Name>`.

## Anmeldung mit Sitzung

Alles unter `/api` außer den folgenden verlangt eine Sitzung (Cookie von Better Auth): `/api/auth`, `/api/status`,
`/api/einladung/:token`, `/api/passwort/:token`, `/api/freigabe/:token`, `/api/geteilt/:token`.

- **Erstes Konto** (`POST /api/auth/sign-up/email`) ist der Inhaber und braucht den Einrichtungscode aus dem Log (Kopfzeile `x-belegt-einrichtungscode`).
- **Weitere** entstehen nur mit Einladung (Kopfzeile `x-belegt-einladung` mit dem Token) und bekommen deren Rolle. Name, E-Mail und Rolle lassen sich nicht über Better Auth ändern.
- **Zweiter Faktor:** Die Plugins liegen unter `/api/auth/two-factor/` und `/api/auth/passkey/` ([Anmeldung](anmeldung.md#zwei-faktor)).
- **Pflicht ohne Faktor:** alles außer `/api/ich` und `/api/konto` antwortet `403` mit `zweiFaktorEinrichten: true`.

## Rechte nach Rolle

| Rolle | API |
| --- | --- |
| Inhaber | alles; nur er schreibt (Notizen auch die Steuerberatung) |
| Steuerberatung | lesen, sonst `403`; Notizen schreiben |
| Prüfer | nur Dokumente (mit Tags, Typen, Feldern), Export, Prüfung, im Zeitraum; außerhalb `404` |
| Mitarbeiter | nur Dokumente, Ordnung, Startseite, eigene Ansichten, im Sichtbereich |

- **Mitarbeiter mit `bearbeiten`** auch Aufnehmen, Einordnen, Ordnung, Sammelbearbeitung, Notizen.
- **Mitarbeiter außerhalb:** `404` für ein Dokument, `409` für eine Änderung, nach der es außerhalb läge, `403` für alles andere ([Zugänge](zugaenge.md)).
- **Entzogener Zugang:** `401`.
- **Fremde Herkunft:** Schreibt ein Browser von anderer Adresse als `BETTER_AUTH_URL` (`Sec-Fetch-Site`, `Origin`, `Referer`), `403`.
- **Audit-Log:** Akteur `nutzer:<E-Mail>`.
- **Größe:** Anfragen ohne Anmeldung höchstens 256 KiB, sonst `413`; sonst zuerst Anmeldung und Recht, dann Größe.

## Bereiche

- [Konto und Anmeldung](#api-konto)
- [Tokens, MCP, OpenAPI und Webhooks](#webhooks)
- [Dokumente aufnehmen](#api-aufnahme)
- [Dokumente lesen und suchen](#api-lesen)
- [Einordnen und ordnen](#api-ordnen)
- [Seiten, Notizen und Ähnliches](#api-seiten)
- [Teilen und öffnen](#api-teilen)
- [Mails](#api-mails)
- [Postfächer](#api-postfaecher)
- [Regeln und Workflows](#api-workflows)
- [Umzug aus Paperless-ngx](#api-paperless)
- [Fristen und Löschen](#api-fristen)
- [Prüfung und Export](#api-pruefung)
- [Startseite und Betrieb](#api-betrieb)

## Konto und Anmeldung { #api-konto }

### Anmelden und abmelden

**`POST /api/auth/sign-up/email`**\
**`POST /api/auth/sign-in/email`**\
**`POST /api/auth/sign-out`**

Einrichten, Anmelden, Abmelden (Better Auth).

### Status

**`GET /api/status`**

- `eingerichtet: true`, sobald es einen Inhaber gibt
- `oidc` (Name des Anbieters oder `null`), `embedOrigin`, `version`, `oeffnenMit` (Name der App oder `null`) und `erechnungPruefung` (ob E-Rechnungen geprüft werden)
- Ohne Sitzung

### Eigener Zugang

**`GET /api/ich`**

- Der angemeldete Zugang mit Rolle
- Beim Prüfer `zeitraum`, beim Mitarbeiter `recht` und `sichtbereich`
- `zweiFaktorEinrichten: true`, solange die Pflicht gilt und die Sitzung keinen zweiten Faktor hat
- `zugriffsprotokoll: {tage}`, solange Zugriffe [protokolliert](zugriffsprotokoll.md#zugriffsprotokoll) werden

### Zweiter Faktor (TOTP)

**`POST /api/auth/two-factor/enable`** (`password`)\
**`…/verify-totp`** (`code`)\
**`…/verify-backup-code`** (`code`)\
**`…/disable`**\
**`…/generate-backup-codes`**

TOTP einrichten (Antwort `totpURI` und `backupCodes`, gilt erst nach dem ersten Code), zweiter Schritt der Anmeldung (nach `sign-in/email` mit `twoFactorRedirect: true`), entfernen, neue Backup-Codes (Better Auth).

### Passkeys

**`GET /api/auth/passkey/generate-register-options`**\
**`POST …/verify-registration`** (`response`, `name`)\
**`GET …/generate-authenticate-options`**\
**`POST …/verify-authentication`** (`response`)\
**`POST …/update-passkey`** (`id`, `name`)\
**`POST …/delete-passkey`** (`id`)

Passkeys (Better Auth, WebAuthn).

### Konto

**`GET /api/konto`**\
**`POST /api/konto/qr`** (`text`: `otpauth://totp/…`)

- Eigener Stand: `totp`, `passkeys` (`id`, `name`, `erstelltAm`), `passwort`, `pflicht`, `einrichten`
- QR-Code als SVG-Pfad (`groesse`, `pfad`)
- Jede Rolle mit Sitzung, kein Token

### Pflicht zum zweiten Faktor

**`GET /api/zwei-faktor`**\
**`PUT /api/zwei-faktor`** (`rollen`)

Rollen mit Pflicht zum zweiten Faktor, nur für den Inhaber, im Audit-Log.

### Zweiten Faktor zurücksetzen

**`POST /api/zugaenge/:id/zwei-faktor-zuruecksetzen`**

- Entfernt TOTP, Backup-Codes und Passkeys eines anderen Zugangs und beendet seine Sitzungen
- Nur für den Inhaber, nie für ihn selbst (`400`), im Audit-Log

### Passwort zurücksetzen

**`POST /api/zugaenge/:id/passwort-zuruecksetzen`**

- Stellt einen Link zum Neusetzen des Passworts aus (`pfad`, nur in dieser Antwort; gilt 24 Stunden und einmal, gespeichert ist nur der Hash)
- Nur für den Inhaber mit Sitzung, nie für ihn selbst (`400`), `404` bei unbekanntem, entzogenem oder passwortlosem Zugang, im Audit-Log

### Zugänge und Einladungen

**`GET /api/zugaenge`** (je Zugang `zweiFaktor`: `totp`, `passkeys`, und `passwort`: ob es ein Passwort gibt)\
**`POST /api/einladungen`** (`rolle`: `steuerberatung`, `pruefer` mit `zeitraum`: `{von, bis}` oder `mitarbeiter` mit `recht`: `lesen` oder `bearbeiten` und `sichtbereich`: `{tags, dokumenttypen, korrespondenten, ohneTags, ohneOrdnung, mailadressen, nurEigeneMails}`; `mailadressen` sind höchstens 50 ganze Adressen, `nurEigeneMails: true` verlangt mindestens eine und außer `ohneTags` keine andere Auswahl, sonst `400`, [Eigene Mails](mitarbeiter-mails.md#eigene-mails))\
**`POST /api/einladungen/:id/zurueckziehen`**

- Zugänge und Einladungen, nur für den Inhaber
- Die Antwort beim Einladen enthält den Link einmal, gespeichert ist nur der Hash des Tokens, gültig 72 Stunden

### Zugang ändern oder entziehen

**`PATCH /api/zugaenge/:id`** (`recht`, `sichtbereich`)\
**`POST /api/zugaenge/:id/entziehen`**

- Recht und Sichtbereich eines Mitarbeiters ändern (`404` für andere Rollen)
- Einen Zugang außer dem Inhaber entziehen, seine Sitzungen enden
- Nur für den Inhaber, beides im Audit-Log

### Einladungslink prüfen

**`GET /api/einladung/:token`**

Öffentlich: ob ein Link noch gilt und für welche Rolle.

### Neues Passwort setzen

**`POST /api/passwort/:token`** (`passwort`, 12 bis 128 Zeichen)

- Öffentlich: setzt mit dem Link das neue Passwort und beendet alle Sitzungen des Zugangs
- `400` bei einem Passwort außerhalb der Länge
- `404`, wenn der Link ungültig, abgelaufen, benutzt oder der Zugang entzogen ist

## Tokens, MCP, OpenAPI und Webhooks { #webhooks }

### API-Tokens

**`GET /api/tokens`**\
**`POST /api/tokens`** (`name`, `recht`: `lesen` oder `schreiben`)\
**`POST /api/tokens/:id/widerrufen`**

- API-Tokens, nur für den Inhaber mit Sitzung
- Die Antwort beim Anlegen enthält den Klartext einmal (`klartext`)

### MCP für KI-Assistenten

**`POST /api/mcp`**

- Model Context Protocol (JSON-RPC: `initialize`, `ping`, `tools/list`, `tools/call`) für KI-Assistenten, mit API-Token
- `GET` antwortet `405` ([Schnittstellen](schnittstelle.md))

### OpenAPI { #openapi }

**`GET /api/openapi.json`**

- OpenAPI 3.1 für Programme
- Ohne Sitzung
- Sie beschreibt die Programmschnittstelle (Dokumente, Ordnung, Aufnahme, Webhooks)
- Verwaltung, die nur mit Sitzung geht (Zugänge, Tokens, Quellen, Workflows, Prüfung …), steht nur auf dieser Seite
- Die eigene Oberfläche nutzt OpenAPI nicht, sie teilt die TypeScript-Typen mit dem Server

### Webhooks

**`GET /api/webhooks`**\
**`POST /api/webhooks`** (`name`, `url`, `arten`: `dokument.aufgenommen`, `dokument.eingeordnet`, `dokument.geloescht`, `dokument.workflow`)\
**`POST /api/webhooks/:id/aktivieren`**\
**`…/deaktivieren`**\
**`PATCH /api/webhooks/:id`** (`name`, `url`, `arten`, alle optional)\
**`DELETE /api/webhooks/:id`**

- Webhooks, nur für den Inhaber mit Sitzung
- Das Geheimnis steht einmal in der Antwort (`geheimnis`) und bleibt beim Ändern
- `503` ohne `BELEGT_SCHLUESSEL`
- `DELETE` antwortet `204`, `404` oder `409`, wenn schon Zustellungen im Protokoll stehen (dann deaktivieren) ([Schnittstellen](schnittstelle.md))

## Dokumente aufnehmen { #api-aufnahme }

### Dokument aufnehmen

**`POST /api/dokumente`** (multipart, Feld `datei`, höchstens 100 MB)

- Nimmt ein Original auf und antwortet mit `201` und dem Dokument
- Liegt dieselbe Datei (SHA-256) schon im Archiv und ist nicht gelöscht, `409` mit `{fehler, vorhanden: {id, asn}}` und nichts Neues ([Erfassen](eingang.md#doppelte-dateien))
- Sieht ein Mitarbeiter das vorhandene Dokument nicht, sind `id` und `asn` `null`

### Stapel teilen

**`POST /api/dokumente?trennen=1`**

- Teilt ein PDF an Trennblättern ([Erfassen](eingang.md#trennblätter)) und antwortet mit `{dokumente: [...], vorhanden: [...]}`, ohne Trennblatt mit dem einen Dokument darin
- `vorhanden` sind Teile, die schon im Archiv lagen
- `409` wie oben, wenn der Stapel selbst oder jedes Teil schon da ist
- `503` mit `Retry-After`, wenn schon zu viele Stapel geteilt werden

### Trennblatt

**`GET /api/trennblatt.pdf`**

Ein Trennblatt zum Ausdrucken.

### Mails aufnehmen

**`POST /api/mails`** (multipart, Feld `datei`: `.eml`, MBOX, PST oder OST)

- Nimmt Mails samt Anhängen auf
- Antwort `neu` und `doppelt` (Dokument-IDs), `anhaengeVorhanden` (Anhänge, die schon als Dokument im Archiv lagen; die Mail verweist darauf)
- Bei PST/OST dazu `pst` (das Dokument der Datei) und `nichtGelesen` (Mails oder Ordner, die sich nicht lesen ließen; fehlt sonst) und `unvollstaendig: true`
- Wenn das Lesen vorher abbrach (die Mails bis dahin sind archiviert; fehlt sonst)
- `leer` zählt leere Mails in einem Archiv, die übersprungen sind
- Eine leere Datei ist `400`

## Dokumente lesen und suchen { #api-lesen }

### Liste und Volltextsuche

**`GET /api/dokumente?suche=…&seite=…&proSeite=…&sortierung=…`**

- Dokumente, neueste zuerst (`sortierung`: `neu`, `alt`, `titel`, `entstanden`, `frist` oder, mit `suche`, `treffer`: beste Treffer zuerst)
- In Seiten: `seite` ab 1, `proSeite` 1 bis 200 (Vorgabe 50, `limit` geht auch)
- Die Zahl aller Treffer steht in der Kopfzeile `X-Gesamt`
- `suche` geht über den Volltext (deutsch, mit Anführungszeichen und Minus wie bei einer Suchmaschine) aus Dateiname, Einordnung und Mail
- Über Teile von Dateiname und Titel, über die Archivnummer (`ASN 123` oder `123`) und, außer für Prüfer, über Notizen
- Mit `suche` hat jeder Eintrag `ausschnitt`: ein Stück des Texts, in dem sie trifft, Treffer zwischen den Zeichen U+0002 und U+0003 (sonst `null`)

### Ein Dokument

**`GET /api/dokumente/:id`**

- Ein Dokument
- Jedes Dokument hat das Feld `asn`, seine Archivnummer, dazu `tags`, `dokumenttyp`, `korrespondent` (`id`, `name` aus der Liste oder `null`) und `felder` (`feldId`, `name`, `typ`, `wert`)

### Filter

**`GET /api/dokumente?tag=…&dokumenttyp=…&feld.<id>=gesetzt`**

- Filter ([Tags und Felder](ordnung.md)): `tag` mehrfach (alle, mit `tagModus=einer` mindestens einer), `dokumenttyp` (ID oder `ohne`), `korrespondent` (ID oder `ohne`), je Feld `feld.<id>=gesetzt`, `feld.<id>.enthaelt=…` (Text, Auswahl, Link)
- `feld.<id>.von=…` und `.bis=…` (Betrag in Cent oder `1.234,56`, Zahl, Datum), `tagNicht` mehrfach (Dokumente mit diesem Tag fallen weg), `ohneTags=1` (nur ohne Tag), `entstandenVon`, `entstandenBis`, `eingegangenVon`
- `eingegangenBis` (JJJJ-MM-TT, Grenzen eingeschlossen, Eingang nach Berliner Zeit; von nach bis ergibt `400`), `mailFrom`
- `mailTo` (An und Cc, mit Sitzung von Inhaber, Steuerberatung oder Prüfer auch die [Empfänger im Umschlag](smtp-journal.md#umschlag))
- `mailSubject` (je ein Teil der Adresse oder des Betreffs, bis 500 Zeichen) und `mailAttachment=1` für [Mails](suche.md#mails)
- Auch als Kürzel in `suche`, zusammen höchstens 10 verschiedene (sonst `400` mit `code: "too_many_mail_filters"`)
- `400` bei unpassendem Filter
- Jeder Eintrag hat `tags`, `dokumenttyp` und `korrespondent`

### Gruppen der Liste

**`GET /api/dokumente?gruppe=offen|pflicht|freiwillig|frei|loeschbar|geloescht|erechnung_ungueltig`**

- Nur der Eingang, eine Art der Aufbewahrung, was gelöscht werden darf, die Löschnachweise oder E-Rechnungen, die der KoSIT-Validator abgelehnt hat
- Ohne `gruppe` keine gelöschten

### Original herunterladen

**`GET /api/dokumente/:id/datei`**

- Das Original als Download
- Mit `?ansicht=1` kommen Bilder (JPEG, PNG, WebP) zum Anzeigen im Browser, PDFs nicht mehr (ihre Seiten liefert `/seiten`)
- `409`, wenn die Datei fehlt oder ihr Hash nicht mehr stimmt
- `403` mit `code: "bcc"` für Mitarbeiter und Tokens, wenn eine Mail [Blindkopien](mitarbeiter-mails.md#blindkopien) nennt

### ZIP

**`GET /api/dokumente/zip?ids=…`** (1 bis 200 IDs, mit Komma getrennt)

- Die Originale als ZIP unter lesbaren Namen ([Suchen und filtern](suche.md#zip)), in der Reihenfolge der IDs
- Nur sichtbare, unsichtbare fehlen ohne Hinweis
- `404`, wenn keines bleibt, `413` über 2 GB zusammen

### Vorschaubild

**`GET /api/dokumente/:id/vorschaubild`**

- Vorschaubild der ersten Seite als PNG oder JPEG (`Content-Type`), abgeleitet ([Das Dokument](dokument.md#vorschaubilder))
- `404` ohne, `410` nach der Löschung
- In der Liste sagt `vorschaubild`, ob es eins gibt, und `seiten` die Seitenzahl (oder `null`)

### Seitenbilder und Text

**`GET /api/dokumente/:id/seiten`**\
**`GET /api/dokumente/:id/seiten/:nr`**\
**`GET /api/dokumente/:id/seiten/:nr/text`**

- Die Seiten eines PDFs für die [Vorschau](dokument.md#vorschau): Seitenzahl (`anzahl`) und Größe der ersten 200 Seiten in Punkt (`groessen`: `[{breite, hoehe}]`)
- Eine Seite als PNG oder JPEG (`Content-Type`) mit `?breite=` 200 (Vorgabe), 600, 900, 1200 oder 1800 Pixel
- Ihr Text als Zeilen aus Wörtern mit Lage in Punkt (`lines[].words[]`: `text`, `x`, `y`, `width`, `height`)
- `?fassung=archivfassung` oder `ansicht` nimmt statt des Originals das durchsuchbare PDF oder die Ansicht einer Office-Datei
- Nur mit Sitzung
- `404` ohne PDF, Fassung oder Seite, `409`, wenn die Datei fehlt oder ihr Hash nicht mehr stimmt, `410` nach der Löschung, `422` mit `code`
- Wenn sich das PDF nicht lesen lässt (`password`, `unreadable`, `too-large`, `timeout`, `memory`; zehn Minuten lang kommt dann dieselbe Antwort sofort, nach drei Aufträgen an der Zeit- oder Speichergrenze für jede Seite des Dokuments)
- `503` mit `Retry-After` und `code`, wenn zu viele Seiten warten (`busy`, auch ab 60 offenen Aufträgen einer Person; ihre Aufträge gehen einer nach dem anderen an den Leser) oder der Arbeitsprozess unerwartet endete (`crashed`, `closed`)
- Der nächste Versuch geht wieder an den Leser

### Suche in der Vorschau

**`GET /api/dokumente/:id/suche?q=`**

- Sucht den Text (1 bis 256 Zeichen) im PDF für die [Vorschau](dokument.md#vorschau)
- Ohne Rücksicht auf Groß- und Kleinschreibung: `hits` (`page` ab 1, `boxes` in Punkt wie die Wörter) und `truncated`, wenn die Suche an ihrer Grenze aufhörte
- Nicht im Cache
- `?fassung=` und die Fehler wie bei `/seiten`, `400` ohne oder mit zu langem `q`

### Office-Ansicht

**`GET /api/dokumente/:id/ansicht`**

- Die Ansicht einer Office-Datei als PDF zum Herunterladen, abgeleitet
- `404` ohne Ansicht (`ansicht: false` in `GET /api/dokumente/:id`)

### Durchsuchbares PDF

**`GET /api/dokumente/:id/archivfassung`**

- Das durchsuchbare PDF eines Scans (PDF/A-2b, [Das Dokument](dokument.md#durchsuchbares-pdf)) zum Herunterladen, abgeleitet, als „… (durchsuchbar).pdf“
- `404` ohne (`archivfassung: false` in `GET /api/dokumente/:id`), `410` nach der Löschung

### Gelesener Inhalt

**`GET /api/dokumente/:id/inhalt`**

- Was der Worker gelesen hat: `erechnung` (Beträge in Cent), `textLaenge`, `ocr` (Text aus der Texterkennung), `ocrSeiten` (`gelesen`, `gesamt`, wenn die Texterkennung [nicht alle Seiten](dokument.md#lange-scans) gelesen hat, sonst `null`)
- `fehler`, `pruefung` (Ergebnis des KoSIT-Validators: `gueltig`, `szenario`, `fehler`, `warnungen`, `meldungen` mit `stufe`, `code`, `text`, `geprueftAm`; `null` ohne, [Zusatzdienste einschalten](dienste.md#erechnung-pruefen))
- `null`, solange nichts gelesen ist

### Verlauf

**`GET /api/dokumente/:id/verlauf`**

Einträge des Audit-Logs zum Dokument (auch Tags, Dokumenttyp, Korrespondent und Feldwerte, mit `detail`: deren Name; Einordnungen mit `detail`: ihr Korrespondent, wie er beim Einordnen hieß; Ableitungen mit `detail`: Operation und `richtung`: `aus` oder `daraus`) und sein Siegel.

### Nachweis

**`GET /api/dokumente/:id/nachweis`**\
**`GET /api/dokumente/:id/nachweis.pdf`**

- Nachweis über das Original ([Prüfung](pruefung.md#nachweis)): `dokument` (`id`, `dateiname`, `sha256`, `groesse`, `asn`, `eingegangenAm`), `eingangSeq`, `siegel`, `ereignisse` wie beim Verlauf
- `loeschung` (`beantragtVon`, `beantragtAm`, `bestaetigtVon`, `bestaetigtAm`, `seq` im Audit-Log; `null`, solange das Dokument nicht gelöscht ist)
- `zeitstempel` (erster nach dem Eingang oder `null`) und `pruefung` (letzte Prüfung der Kette oder `null`)
- Als PDF dasselbe zum Weitergeben

## Einordnen und ordnen { #api-ordnen }

### Einordnen

**`POST /api/dokumente/:id/einordnung`** (`art`, `entstanden`, optional `freiwilligBis`, `titel`, `korrespondent`)

- Ordnet ein
- Die Frist rechnet Belegt nach § 147 AO
- `korrespondent` ist ein Name: ein vorhandener Eintrag der Liste (ohne Groß- und Kleinschreibung) oder ein neuer
- Er wird dem Dokument zugeordnet

### Ordnung setzen

**`POST /api/dokumente/:id/ordnung`** (`tagsHinzu`, `tagsWeg`, `dokumenttyp` (ID oder `null`), `korrespondent` (ID oder `null`), `felder`: `[{feldId, wert}]`)

- Tags, Dokumenttyp, Korrespondent und Feldwerte setzen
- `wert` `null` entfernt, ein Betrag in Cent oder als `1.234,56`
- Antwort der neue Stand
- `400` bei ungültigem Wert, `409` nach der Löschung, `503` mit `code: "saved_not_logged"`, wenn die Änderung gespeichert ist, sich der Zugriff aber [nicht protokollieren](zugriffsprotokoll.md#zugriffsprotokoll) ließ

### Sammelbearbeitung

**`POST /api/dokumente/sammeln`** (`ids`: 1 bis 500, dazu wie bei `ordnung` und optional `einordnung`: wie beim Einordnen, `entstanden` auch `eingang`, `nurOffene` (Vorgabe `true`))

- Sammelbearbeitung in einer Transaktion
- Antwort `ok` und `ergebnisse` je Dokument (`ok`, `eingeordnet` oder `fehler`)
- Scheitert eines, `409` und nichts ist geändert

### Vorschläge

**`GET /api/dokumente/:id/vorschlag`**

- `vorschlag`: die erste passende aktive Regel oder `null`
- `erechnung`: Kopfdaten einer erkannten E-Rechnung oder `null`
- `zuordnung`: Vorschlag der Zuordnungsregeln (`korrespondent`, `dokumenttyp`, `tags` mit Namen, `uebersprungen`: Regeln über dem Zeitlimit) oder `null`
- `gelernt`: gelernter Vorschlag (`art`, `korrespondent`, `dokumenttyp`, `tags`, je mit `sicherheit`, `anzahl` und `woerter`) ohne, was Regel und Zuordnungsregel schon vorschlagen, oder `null`
- `ki`: Vorschlag des Sprachmodells oder `null`
- Regel und `ki` mit `ordnung` (Tags, Dokumenttyp, Korrespondent, Feldwerte mit Namen) oder `null`
- `import`: `titel`, `korrespondent`, `entstanden` und `herkunft` aus einem Import ([Von Paperless-ngx zu Belegt](umzug.md)) oder `null`

### Tags

**`GET /api/tags`**\
**`POST /api/tags`** (`name`, `farbe`)\
**`PATCH /api/tags/:id`**\
**`DELETE /api/tags/:id`**

- Tags
- `farbe` eine von `grau`, `rot`, `orange`, `gelb`, `gruen`, `tuerkis`, `blau`, `violett`, `rosa`
- `409` bei doppeltem Namen
- Löschen entfernt die Zuordnungen

### Dokumenttypen

**`GET /api/dokumenttypen`**\
**`POST /api/dokumenttypen`** (`name`, `vorgabeArt` oder `null`)\
**`PATCH …/:id`**\
**`DELETE …/:id`**

Dokumenttypen.

### Korrespondenten

**`GET /api/korrespondenten`**\
**`POST /api/korrespondenten`** (`name`, bis 300 Zeichen)\
**`PATCH …/:id`**\
**`DELETE …/:id`**

- Korrespondenten ([Tags und Felder](ordnung.md#korrespondenten)) mit `anzahl` (ohne gelöschte Dokumente; ein Prüfer sieht nur die mit Dokumenten seines Zeitraums)
- `409` bei doppeltem Namen und beim Löschen, solange Dokumente ihn haben

### Korrespondenten zusammenführen

**`POST /api/korrespondenten/:id/zusammenfuehren`** (`ziel`)

- `:id` geht in `ziel` auf: Dokumente, Regeln und Workflows bekommen `ziel`, `:id` verschwindet
- Antwort `ziel`
- `409` bei `ziel` = `:id`

### Zuordnungsregeln

Felder bei Tags, Dokumenttypen und Korrespondenten: `abgleich` (`keiner`, `irgendein_wort`, `alle_woerter`, `exakt`, `regex`, `unscharf`, `automatisch`), `abgleichText` (bis 500 Zeichen), `grossKleinEgal`.

- In `POST` und `PATCH`, in `GET` immer dabei ([Tags und Felder](ordnung.md#zuordnungsregeln))
- `400` bei einem regulären Ausdruck, der sich nicht übersetzen lässt

### Eigene Felder

**`GET /api/felder`**\
**`POST /api/felder`** (`name`, `typ`: `text`, `zahl`, `betrag`, `datum`, `ja_nein`, `auswahl`, `link`, bei `auswahl` `optionen`)\
**`PATCH …/:id`** (`name`, `optionen`)\
**`DELETE …/:id`**

- Eigene Felder
- Der Typ ist fest

### Gespeicherte Ansichten

**`GET /api/ansichten`**\
**`POST /api/ansichten`** (`name`, `parameter`: Suchparameter des Archivs, `fuerAlle`)\
**`PATCH /api/ansichten/:id`**\
**`DELETE /api/ansichten/:id`**\
**`POST /api/ansichten/reihenfolge`** (`ids`)

- Gespeicherte Ansichten ([Suchen und filtern](suche.md#gespeicherte-ansichten)), nur mit Sitzung: die eigenen und, außer für Prüfer, die für alle freigegebenen (`eigene: false`)
- Ändern nur eigene, sonst `404`
- `fuerAlle` nur der Inhaber (`403`)
- `409` bei doppeltem Namen

## Seiten, Notizen und Ähnliches { #api-seiten }

### Seiten bearbeiten

**`POST /api/dokumente/:id/seiten`** (`operation`: `drehen` mit `drehungen`: `[{seite, grad: 90 | 180 | 270}]`, `entfernen` mit `seiten`, `teilen` mit `nach`)

- Legt aus einem PDF ein neues Dokument an, beim Teilen zwei ([Das Dokument](dokument.md#seiten-bearbeiten))
- Das Original bleibt
- Antwort `201` mit `{dokumente: [...]}`
- `400` bei Seiten, die es nicht gibt, oder keinem PDF, `410` nach der Löschung, `422` bei einem PDF, das sich nicht bearbeiten lässt
- Nur der Inhaber mit Sitzung

### PDFs zusammenfügen

**`POST /api/dokumente/zusammenfuegen`** (`ids`: 2 bis 20 PDFs in der gewünschten Reihenfolge)

- Fügt die PDFs zu einem neuen Dokument zusammen
- Antwort `201` mit dem Dokument
- Nur der Inhaber mit Sitzung

### Ableitungen

**`GET /api/dokumente/:id/ableitungen`**

- `aus` (woraus das Dokument abgeleitet ist) und `daraus` (was daraus abgeleitet wurde), je mit `dokumentId`, `asn`, `operation`, `parameter`, `position`, `akteur`, `erstelltAm`
- Ein Prüfer sieht nur Dokumente seines Zeitraums

### Ähnliche Dokumente

**`GET /api/dokumente/:id/aehnliche`**

- Bis zu fünf ähnliche Dokumente ([Das Dokument](dokument.md#ähnliche-dokumente)) mit `id`, `asn`, `dateiname`, `titel`, `mimeType`, `vorschaubild`
- Ohne gelöschte, ein Prüfer nur in seinem Zeitraum

### Notizen

**`GET /api/dokumente/:id/notizen`**\
**`POST /api/dokumente/:id/notizen`** (`text`: 1 bis 5000 Zeichen)

- Notizen ([Das Dokument](dokument.md#notizen)), älteste zuerst, ohne zurückgezogene
- Je `id`, `text`, `erstelltVon`, `erstelltAm`
- Inhaber und Steuerberatung, nicht Prüfer
- `409` nach der Löschung

### Notiz zurückziehen

**`POST /api/dokumente/:id/notizen/:notiz/zurueckziehen`**

- Blendet eine Notiz aus
- Wer sie schrieb oder der Inhaber, sonst `404`

## Teilen und öffnen { #api-teilen }

### Link für „Öffnen mit …“

**`POST /api/dokumente/:id/freigabe`**

- Link für „Öffnen mit …“ ([Schnittstellen](schnittstelle.md#öffnen-mit-einer-anderen-app)): `url` (Adresse der App mit Link), `gueltigBis`
- Auch die Steuerberatung
- `409` bei einem [Journalbericht](smtp-journal.md#journalberichte) oder einer Mail [mit Blindkopien](mitarbeiter-mails.md#blindkopien)

### Original über den Freigabe-Link

**`GET /api/freigabe/:token`**

- Öffentlich, nur mit dem Link: das Original, zehn Minuten lang
- `404` danach, `410` nach der Löschung

### Teilen per Link

**`POST /api/dokumente/:id/links`**

- Teilen per Link ([Teilen per Link](teilen.md)), nur der Inhaber mit Sitzung: `{tage: 1 | 7 | 30}`, Antwort `id`, `url`, `gueltigBis`
- Den Link gibt es nur hier
- `409` bei einem [Journalbericht](smtp-journal.md#journalberichte) oder einer Mail [mit Blindkopien](mitarbeiter-mails.md#blindkopien)

### Geteilte Links ansehen

**`GET /api/dokumente/:id/links`**

Die gültigen geteilten Links mit `abrufe` und `letzterAbruf`, nur der Inhaber.

### Link widerrufen

**`POST /api/dokumente/:id/links/:link/widerrufen`**

Widerruft einen geteilten Link, nur der Inhaber.

### Geteiltes Original laden

**`GET /api/geteilt/:token`**

- Öffentlich, nur mit dem geteilten Link: das Original als Download, jeder Abruf mit Zeitpunkt festgehalten
- `404` nach Ablauf oder Widerruf, `410` nach der Löschung

## Mails { #api-mails }

### Mail eines Dokuments

**`GET /api/dokumente/:id/mail`**

- Kopf (`kopie`: Cc, `null` wenn unbekannt, weil vor dieser Angabe archiviert; `journalbericht`: `journalbericht` oder `unlesbarer_bericht`, wenn das Original ein [Journalbericht](smtp-journal.md#journalberichte) ist, sonst `null`)
- Text, Anhänge (je `dokumentId`, `dateiname`, `mimeType`, `eingebettet` und `vorhanden`: lag schon im Archiv) und Unterhaltung
- Für einen Anhang mit `ausMail`

### Mails im Archiv finden

**`POST /api/mails/vorhanden`** (`messageIds`: 1 bis 500, mit spitzen Klammern wie im Kopf der Mail, `<abc@example.org>`, oder ohne wie bei [JMAP](https://www.rfc-editor.org/rfc/rfc8621.html#section-4.1.2.5), `abc@example.org`)

- Antwort `vorhanden`: je Treffer `messageId`, geschrieben wie in der Anfrage, und `dokumentId`, bei mehreren Mails mit derselben Message-ID die zuerst archivierte, die der Zugang sieht
- Was fehlt, nicht sichtbar oder gelöscht ist, steht nicht darin, ohne Unterschied
- Gefunden werden Mails aus Postfächern, SMTP-Journal und Import (`POST /api/mails`), nicht als Dokument hochgeladene oder angehängte `.eml` und keine Mail, deren Message-ID fehlt oder sich nicht lesen ließ
- Ein Treffer heißt: Eine Mail mit dieser Message-ID liegt im Archiv. Ob es genau diese ist, zeigen Datum und Absender (`GET /api/dokumente/:id/mail`)
- Inhaber, Steuerberatung, Mitarbeiter und jedes API-Token
- `400` bei leerer, zu langer oder ungültiger Liste, `413` über 1 MB

### Enthaltene Mail

**`GET /api/dokumente/:id/enthaltene-mail`**

- Die Mail aus einem [Journalbericht von Exchange](smtp-journal.md#journalberichte), Byte für Byte
- `404`, wenn das Dokument keiner ist oder er sich nicht lesen lässt, `403` wie bei `/datei`, wenn sie selbst Blindkopien nennt
- `GET /api/dokumente/:id/datei` antwortet bei einem Bericht Mitarbeitern und Tokens `403`, denn er nennt BCC

### Mail zurücklegen

**`POST /api/dokumente/:id/zuruecklegen`** (`quelleId`, `ordner`: `id` aus `GET /api/quellen/:id/ordner`, ohne Angabe „Aus dem Archiv“; `blindkopienBestaetigt`)

- [legt eine archivierte Mail in ein Postfach zurück](mail-aktionen.md#zuruecklegen): `201` mit `ergebnis` (`abgelegt`), `postfach`
- `ordner` und `unveraendert` (`false`, wenn der Mailserver sie umschrieb), `200` mit `vorhanden`, wenn sie dort schon lag
- `400` Ordner fehlt oder ist ein Papierkorb, `409` Ordner gesperrt, Postfach deaktiviert oder nur lesbar (`ablage: false` in `GET /api/quellen`)
- Original fehlt oder passt nicht zum Hash, ein Versuch läuft, oder mit `grund: "blindkopien"`
- Wenn das Original Blindkopien nennt oder sich nicht sicher lesen lässt und `blindkopienBestaetigt: true` fehlt, `410` gelöscht
- `502` mit dem Grund des Mailservers, `503` mit `code: "not_logged"`, wenn sich der Zugriff nicht [protokollieren](zugriffsprotokoll.md#zugriffsprotokoll) ließ
- Dann ging nichts ins Postfach
- Nur der Inhaber mit Sitzung, kein API-Token

### Zustellungen

**`GET /api/dokumente/:id/zustellungen`**

- Zustellungen über das [SMTP-Journal](smtp-journal.md#umschlag), älteste zuerst: `umschlagVon` (leer bei `<>`), `umschlagAn` (auch BCC), `herkunft` (`umschlag`, `journalbericht` oder `unlesbarer_bericht`), `zugestelltAm`
- Leer für andere Mails
- Nur Inhaber, Steuerberatung und Prüfer
- Mitarbeiter und jedes API-Token `403`

## Postfächer { #api-postfaecher }

### Postfächer

**`GET /api/quellen`**\
**`POST /api/quellen`** (`name`, `host`, `port`, `tls`, `benutzer`, `passwort`, `ordner`, `art`: `imap` oder `jmap`)\
**`POST /api/quellen/:id/abrufen`**\
**`…/aktivieren`**\
**`…/deaktivieren`**\
**`PATCH /api/quellen/:id`** (`name`, `host`, `port`, `tls`, `benutzer`, `ordner`, `passwort`, alle optional; `art` nicht)\
**`DELETE /api/quellen/:id`**

- Postfächer
- Das Passwort geht nur hinein
- `503` ohne `BELEGT_SCHLUESSEL`
- `POST …/abrufen` antwortet `{ neu, doppelt, anhaengeVorhanden, fehler }`
- Läuft für das Postfach schon ein Abruf, ist er nicht doppelt gestartet, und die Antwort hat zusätzlich `laeuft: true` (mit `neu: 0`)
- Bei einem deaktivierten Postfach `409`
- Wird es während des Abrufs deaktiviert, endet er vor der nächsten Mail mit `deaktiviert: true`
- `POST` prüft zuerst die Verbindung (15 s): Schlägt sie fehl
- Antwortet `422` mit `{ fehler, grund, details }` (`grund`: `anmeldung`, `server`, `ordner`, `zeit` oder `unbekannt`; `details` ohne Passwort, höchstens 500 Zeichen) und speichert nichts
- Sonst `201` und der erste Abruf startet, ohne dass die Antwort auf ihn wartet
- Anlegen, Ändern und Entfernen nur der Inhaber mit Sitzung: Server, Port, Benutzer oder das Abschalten von TLS eines Passwort-Postfachs nur mit neuem `passwort` (sonst `400`)
- Ändert sich Server, Port, Benutzer oder Ordner, beginnt der Abruf von vorn
- Bei anderem Server, Port oder Benutzer entfallen die vorgemerkten Aktionen
- Bei OAuth-Postfächern sind Passwort, Server, Port, TLS und Benutzer nicht änderbar (`400`)
- `DELETE` antwortet `204`, `404` oder `409`, wenn schon Aktionen im Postfach protokolliert sind (dann deaktivieren)
- Nur bei [Google Workspace](firmenpostfaecher.md#firmenpostfaecher-google): `unfertig` beim Abrufen und `abrufUnfertig` an der Quelle heißen, dass die Zeit eines Abrufs um war und der nächste dort weitermacht
- Bei IMAP und Google Workspace zählen `refused` beim Abrufen und `refusedMails` in der Liste Mails, die [nicht ankamen](postfaecher.md#fehlende-mails)

### Aktion nach dem Abholen

**`POST /api/quellen/:id/aktion`** (`aktion`: `keine`, `gelesen`, `markieren`, `verschieben`, `loeschen`; `ziel`, `warteStunden`, `nachSperre`, `loeschenBestaetigt`)\
**`GET /api/quellen/:id/ordner`**\
**`GET /api/quellen/:id/abgerufene-ordner`**\
**`GET /api/quellen/:id/aktionen`**

- Aktion nach dem Abholen ([Aktionen im Postfach](mail-aktionen.md#nach-dem-abholen))
- Einstellen und Ordner nur der Inhaber mit Sitzung
- `ordner` liefert je Ordner `id` und `pfad`
- `ziel` ist die `id` (bei IMAP der Pfad, bei JMAP die Mailbox-ID)
- `400` bei verschieben in einen Ordner, den es nicht gibt, bei löschen oder verschieben in einen Papierkorb (`papierkorb` in `ordner`) ohne `loeschenBestaetigt: true` und bei `nachSperre` ohne S3
- `502`, wenn das Postfach nicht erreichbar ist (nur ein fester Satz je Grund, nie der Text des Servers)
- `abgerufene-ordner` nennt bei einem Postfach mit `alleOrdner` je Ordner `ordner`, `stand` (`abgerufen`, `ausgenommen`, `eigene_quelle`) und `fehler`, sonst `404`
- Nur der Inhaber mit Sitzung
- `aktionen` liefert `stand` (`offen`, `erledigt`, `entfallen`, `fehlgeschlagen`), die letzten 50 `eintraege` des Protokolls und `objektsperre`

### Postfächer per OAuth

**`GET /api/oauth`**\
**`GET /api/oauth/:anbieter/start?name=&ordner=`**\
**`GET /api/oauth/rueckkehr`**

- Postfächer bei `microsoft` oder `google` per OAuth verbinden, nur der Inhaber
- Leitet zum Anbieter und zurück nach `/quellen?oauth=…`

### Firmenzugang

**`GET /api/firmenzugang`**\
**`PUT /api/firmenzugang`** (Microsoft: `mandant`, `clientId`, `geheimnis`, `postfach`; Google: `schluessel` mit dem Inhalt der JSON-Datei, `admin`, `postfach`)\
**`DELETE /api/firmenzugang`**\
**`POST /api/firmenzugang/abgleichen`**

- Zugang zu allen [Postfächern einer Firma](firmenpostfaecher.md) in Microsoft 365 oder Google Workspace, alles nur für den Inhaber mit Sitzung
- `?anbieter=microsoft` (Vorgabe) oder `google` wählt den Zugang, sonst `400`
- `GET` liefert `zugang` (ohne Geheimnis, oder `null`) und `postfaecher` (`id`, `adresse`, `name`, `gefundenAm`, `verschwundenAm`, `gesehen`, `ordner`: die einzeln angebundenen, `deaktiviert`: die davon deaktivierten, `alleOrdner`: `aktiv`, `deaktiviert` oder `null`)
- `PUT` prüft Anmeldung, Liste und `postfach`, dann speichert es
- Sonst `422` mit `fehler`, `grund` (`app`, `verzeichnis`, `postfach`) und `details`
- `409` bei einem anderen Mandanten oder einer anderen Domain, solange Postfächer daraus angebunden und nicht deaktiviert sind (`fehler` nennt den eingetragenen), ebenso `DELETE`
- `abgleichen` antwortet wie `GET`, `502`, wenn der Anbieter die Liste nicht gibt

### Firmenpostfächer anbinden

**`POST /api/firmenpostfaecher/:id/verbinden`** (`ordner`: `"alle"` oder eine Liste aus `posteingang` und `gesendet`)\
**`POST /api/firmenpostfaecher/gesehen`** (`ids`)

- Bindet ein Postfach der Firma an: mit `"alle"` eine Quelle für alle Ordner (`201` mit `ordner: "alle"`), sonst je Ordner eine
- Bei mehreren für Gesendetes für jeden (`201` mit den Pfaden in `ordner`, ohne schon angebundene, die deaktiviert sind)
- `422` mit `grund` wie bei `POST /api/quellen`, dann ist nichts angelegt
- Schon Angebundenes bleibt
- `409`, wenn die Wahl schon angebunden, aber deaktiviert ist
- `gesehen` bestätigt den Hinweis auf neue und verschwundene Postfächer (`204`)
- Nur der Inhaber mit Sitzung

## Regeln und Workflows { #api-workflows }

### Regeln

**`GET /api/regeln`**\
**`POST /api/regeln`** (`name`, `wenn`, `dann` (Art oder `null`), optional `ordnung`: `{tags, dokumenttyp, korrespondent, felder: [{feldId, wert}]}`)\
**`POST /api/regeln/:id/aktivieren`**\
**`…/deaktivieren`**

- Regeln
- Ohne `dann` braucht eine Regel mindestens einen Tag, Dokumenttyp, Korrespondenten oder Feldwert (`400` sonst), ihr Vorschlag hat dann `art: null`
- `GET` liefert `ordnung` mit Namen
- `409` bei unbekanntem Tag, Typ oder Feld, `400` bei unpassendem Wert

### Workflows

**`GET /api/workflows`**\
**`POST /api/workflows`** (`name`, `ausloeser`: `eingang` oder `eingeordnet`, `bedingungen`, `aktionen`, `anhalten`)\
**`POST /api/workflows/:id/aktivieren`**\
**`…/deaktivieren`**\
**`DELETE /api/workflows/:id`**\
**`POST /api/workflows/reihenfolge`** (`ids`)

- Workflows ([Workflows](workflows.md))
- Lesen Inhaber und Steuerberatung, ändern nur der Inhaber mit Sitzung
- `bedingungen`: `quellen`, `dateinameEnthaelt`, `betreffEnthaelt`, `absender`, `domain`, `anhangTyp`, `textEnthaelt`, `mimeTyp`, `tags`, `dokumenttyp` (ID oder `ohne`), `korrespondent` (ID oder `ohne`), `postfach`, `unterordner`
- `aktionen` (1 bis 20) mit `art`: `tagsHinzu`/`tagsWeg` (`tags`), `dokumenttyp`, `korrespondent`, `feld` (`feldId`, `wert`), `notiz` (`text`), `webhook`
- `senden` (`url`, `dateifeld`, optional `kopfzeile`: `{name, wert}` und `felder`: `[{name, wert}]` mit Platzhaltern; der Wert der Kopfzeile geht nur hinein, `GET` liefert `gesetzt: true`; `503` ohne `BELEGT_SCHLUESSEL`, [Workflows](workflows.md#original-an-adresse-senden))
- `einordnen` (`als`, `entstanden`: `eingang` oder `erechnung`, optional `freiwilligBis`, `titel`, `korrespondent`, dazu `ausdruecklich: true`, sonst `400`)
- `409` bei doppeltem Namen oder unbekanntem Tag, Typ, Korrespondenten oder Feld

### Weitergaben

**`GET /api/dokumente/:id/weitergaben`**

- Was die Aktion `senden` mit dem Dokument getan hat: je `workflowName`, `ziel` (Host), `stand` (`offen`, `gesendet`, `fehlgeschlagen`, `entfallen`), `versuche`, `letzterVersuch`, `naechsterVersuch`, `httpStatus`, `fehler`, `gesendetAm`
- Inhaber und Steuerberatung

### Läufe der Workflows

**`GET /api/workflows/laeufe`**

Die letzten 50 Läufe, die etwas taten oder scheiterten (`?alle=1` auch „trifft nicht“ und „angehalten“), mit `workflowName`, `dokumentId`, `asn`, `ergebnis`, `aktionen`, `fehler`, `zeitpunkt`.

## Umzug aus Paperless-ngx { #api-paperless }

### Paperless-Quellen

**`GET /api/paperless/quellen`**\
**`POST /api/paperless/quellen`** (`name`, `url`, `token`)\
**`POST /api/paperless/quellen/:id/starten`**

- Umzug aus Paperless-ngx über die API ([Von Paperless-ngx zu Belegt](umzug.md)), nur der Inhaber mit Sitzung
- Das Token geht nur hinein
- Starten antwortet `201` mit dem Lauf, `409`, wenn für die Quelle schon einer läuft
- `503` ohne `BELEGT_SCHLUESSEL`

### Paperless-Export hochladen

**`POST /api/paperless/export?name=…`** (Körper: das ZIP, höchstens `IMPORT_MAX_GB`)

- Export aus `document_exporter --zip` hochladen
- `201` mit dem Lauf, `400` ohne ZIP, `413` zu groß, `503` ohne `IMPORT_ORDNER`

### Paperless-Läufe

**`GET /api/paperless/importe`**\
**`GET /api/paperless/importe/:id/fehler`**\
**`POST /api/paperless/importe/:id/abbrechen`**

- Läufe mit `status` (`wartet`, `laeuft`, `fertig`, `abgebrochen`, `fehler`), `gesamt`, `uebernommen`, `doppelt`, `fehler`, `hinweise`
- Fehler je Paperless-ID mit Grund
- Abbrechen hält nach dem laufenden Dokument an

### Paperless-Zuordnungen

**`GET /api/paperless/zuordnungen`**\
**`POST /api/paperless/zuordnungen`** (`art`: `dokumenttyp` oder `tag`, `name`, `zielArt`)\
**`DELETE /api/paperless/zuordnungen/:id`**

- Zuordnung zur Art für den Import
- `409` bei doppeltem Namen

## Fristen und Löschen { #api-fristen }

### Sperren

**`GET /api/sperren`**\
**`POST /api/sperren`** (`grund`, `von`, `bis`)\
**`POST /api/sperren/:id/aufheben`**

Sperren.

### Löschung beantragen

**`POST /api/dokumente/:id/loeschung`**

- Beantragt die Löschung (sofort gelöscht nur, wenn das Dokument nie anders als frei eingeordnet war)
- `409` mit Grund, wenn die Frist läuft, eine Sperre greift oder nicht eingeordnet ist

### Löschungen

**`GET /api/loeschungen`**\
**`POST /api/loeschungen/:id/bestaetigen`**\
**`DELETE /api/loeschungen/:id`**

- Anträge, Bestätigung durch eine zweite Person (auch die Steuerberatung), Antrag zurückziehen
- `GET /api/dokumente/:id/datei` antwortet danach mit `410`

### Fristen-Übersicht

**`GET /api/fristen/uebersicht`**

Zahlen für die Seite Fristen.

### Fristvorschau

**`GET /api/fristen/vorschau?art=…&entstanden=…&freiwilligBis=…`**

- Frist vor dem Einordnen, ohne zu speichern ([Fristen](fristen.md#einordnen)): `{bis, grund, jahre, gesperrt}`
- `gesperrt` sagt, ob `entstanden` in einer offenen Sperre liegt, und fehlt für Mitarbeiter und API-Tokens (sie sehen keine Sperren)
- `400` mit `fehler` bei unbekannter Art, falschem oder nicht vorhandenem Datum, freiwillig ohne Datum
- Auch für Tokens mit dem Recht lesen und Mitarbeiter mit dem Recht bearbeiten

### Fristvorlagen

**`GET /api/fristvorlagen`**\
**`POST /api/fristvorlagen`** (`name` 1 bis 100 Zeichen, `monate` 1 bis 1200)\
**`DELETE /api/fristvorlagen/:id`**

- Eigene Fristvorlagen ([Fristen](fristen.md#eigene-vorlagen))
- Lesen auch Mitarbeiter mit dem Recht bearbeiten, anlegen und löschen nur der Inhaber
- `409` bei doppeltem Namen

## Prüfung und Export { #api-pruefung }

### Prüfung

**`GET /api/pruefung`**

- Befunde zu Hash-Kette, Kopf, Siegeln und Abgleich, `ok: true`, wenn es keine gibt
- Mit `?dateien=1` auch jede Datei gegen ihren Hash und in `ohneDokument` Dateien im Speicher ohne Dokument (`anzahl`, erste `namen`; nicht für Prüfer)
- `bericht` mit Zeitpunkt, Prüfwert und Zahlen

### Kette

**`GET /api/kette`**\
**`POST /api/kette/pruefen`**

- Der letzte gespeicherte Lauf der [täglichen Prüfung](pruefung.md#taegliche-pruefung) (`lauf`: `geprueftAm`, `ok`, `befunde`, `befundListe`, `eintraege`, `dauerMs`, `ausgeloestVon`, vor dem ersten `null`) und der neueste Zeitstempel, auch für Prüfer
- Prüfen sofort (Antwort `201` mit dem Lauf, `409`, solange schon ein Lauf prüft) nur der Inhaber mit Sitzung

### Zeitstempel

**`GET /api/zeitstempel`**\
**`GET /api/zeitstempel/:id/token`**

Zeitstempel nach RFC 3161 über die Kette und das Token zum Prüfen mit openssl (auch für Prüfer).

### Z3-Export

**`GET /api/export?von=JJJJ-MM-TT&bis=JJJJ-MM-TT`**

- Datenträger (Z3) als ZIP, gestreamt
- Inhalt in [Prüfung](pruefung.md)

### Verfahrensdokumentation

**`GET /api/verfahrensdoku`**

Verfahrensdokumentation mit `titel`, `stand` (`datum`, `programm`, `version`), Abschnitten mit ihren `luecken`, Zahl der `luecken` und `vollstaendig` ([Verfahrensdokumentation](verfahrensdoku.md)).

### Angaben zum Betrieb

**`GET /api/einstellungen`**\
**`POST /api/einstellungen`** (`firma`, `rechtsform`, `anschrift`, `verantwortlich`, `aufbewahrungsort`, `serverbetrieb`, `datensicherung`, `schluesselablage`, `papierbelege`, `ergaenzungen`, `aufsicht`)

- Angaben zum Betrieb
- Ändern nur der Inhaber

### Zugriffsprotokoll

**`GET /api/zugriffsprotokoll`**\
**`PUT /api/zugriffsprotokoll`** (`an`, `tage`: 1 bis 3650)

- [Zugriffsprotokoll](zugriffsprotokoll.md#zugriffsprotokoll) ein- und ausschalten, nur für den Inhaber mit Sitzung, im Audit-Log
- Ist es an und ein Eintrag scheitert, antworten Wege, die ein Dokument herausgeben
- Mit `503` und `code: "not_logged"` (oder `"saved_not_logged"`, wenn die Änderung schon gespeichert ist), auch der Z3-Export
- Ein ZIP bricht ab, ebenso der Z3-Export, wenn es erst bei einer Datei scheitert

### Zugriffe lesen

**`GET /api/zugriffe?dokument=…&wer=…&von=…&bis=…&seite=…`**

- Einträge des Zugriffsprotokolls, neueste zuerst, nur für den Inhaber mit Sitzung: `eintraege` (`zeit`, `art`, `wer`, `ohneAntwort`, `dokument`), `gesamt`, `proSeite` und `wer` (alle für den Filter)
- `von` und `bis` sind Tage

## Startseite und Betrieb { #api-betrieb }

### Startseite

**`GET /api/start`**

- Zahlen der Startseite ([Eingang einordnen](einordnen.md#startseite)): `eingang`, `gesamt`, `diesesJahr`, `vorjahr` (bis zum selben Tag)
- `verlauf` (Eingänge je Monat der letzten zwölf Monate), außer für Prüfer und Mitarbeiter dazu `fristen` (`anzahl`, `naechste`)
- `loeschantraege`, `sperren` (`aktiv`, `dokumente`), `quellen` (`postfaecher`, `ordner`, `paperless`) und `speicher` (`bytes`, `dateien`, ohne S3 `datentraeger` mit `gesamt` und `frei` in Bytes)
- Für Prüfer und Mitarbeiter nur in Zeitraum oder Sichtbereich
- Nur mit Sitzung

### Kacheln der Startseite

**`GET /api/start/kacheln`**\
**`PUT /api/start/kacheln`** (`ansichten`: bis zu 12 IDs)

- Kacheln der Startseite aus gespeicherten Ansichten, je Zugang in Reihenfolge
- Nur Ansichten, die der Zugang sieht (`404` sonst)

### Stand der Verarbeitung

**`GET /api/verarbeitung`**

- Wie viele Dokumente noch auf ihren Text warten: `textOffen` ([Eingang einordnen](einordnen.md#stand-der-verarbeitung))
- Inhaber und Steuerberatung

### Zustand des Betriebs

**`GET /api/betrieb`**

- Zustand des Betriebs für die Startseite: `datenbank` (Rollen getrennt) und `backup` (letzter Lauf)
- Inhaber und Steuerberatung ([Installieren](betrieb.md))

### Neue Version

**`GET /api/versionspruefung`**\
**`PUT /api/versionspruefung`** (`an`)

- [Hinweis auf neue Versionen](update.md#neue-version) lesen, ein- und ausschalten, nur für den Inhaber mit Sitzung
- Im Audit-Log: `an`, `installiert`, `geprueftAm` (letzte Antwort von GitHub oder `null`) und `neu` (`version`, `hinweise` oder `null`)

### Benachrichtigungen

**`GET /api/benachrichtigungen`**\
**`PUT /api/benachrichtigungen`** (`anlaesse`: je `backup`, `postfach` mit `an` und `tage`, `kette`, `loeschung`, `fristen`, `workflow` mit `an`, `eingang` mit `an` und `anzahl`; `anInhaber`, `weitereEmpfaenger`)\
**`POST /api/benachrichtigungen/test`**

- Benachrichtigungen per Mail ([Benachrichtigungen](benachrichtigungen.md#benachrichtigungen)), nur der Inhaber mit Sitzung: `eingerichtet`, `absender`, `einstellungen` und die letzten 50 `gesendet` (`anlass`, `betreff`, `empfaenger`, `gesendetAm`, `ok`, `fehler`)
- Testmail an die Empfänger, `503` ohne `MAIL_SMTP_URL`, `502` bei einem Fehler des SMTP-Servers

## Speicherung der Originale

Ein Original liegt unter seinem SHA-256 im Speicher (`DOCUMENTS_DIR`); den Typ erkennt Belegt am Inhalt, nicht an der
Endung. Die Zeile in `dokumente` ist ab dem Einfügen versiegelt: Ändern, Löschen und `TRUNCATE` lehnt Postgres ab,
und die Prüfung findet eine Änderung an den Triggern vorbei.
