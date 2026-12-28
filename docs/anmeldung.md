---
title: "Zwei-Faktor, Passkeys und Passwort zurücksetzen"
description: >-
  Konto absichern mit Authenticator-App oder Passkey, zweiten Faktor zur Pflicht machen und vergessene Passwörter sicher neu setzen.
---

# Anmeldung absichern

## Zwei-Faktor einrichten { #zwei-faktor }

Unter **Konto** (unten in der Seitenleiste) richtet jede Person ihren zweiten Faktor selbst ein.

### Authenticator-App (TOTP)

1. Passwort eingeben und den QR-Code scannen (Belegt erzeugt ihn selbst).
2. Mit einem Code bestätigen.
3. Die zehn Backup-Codes speichern. Belegt zeigt sie einmal, auch als Textdatei; jeder gilt einmal.

Neue Backup-Codes und Entfernen verlangen das Passwort.

### Passkey

Mit Namen hinzufügen (Fingerabdruck, Gesicht, Sicherheitsschlüssel), umbenennen oder entfernen.

### So meldest du dich an

- **Passwort,** dann Code aus der App oder ein Backup-Code.
- **„Passkey verwenden“** meldet ohne Passwort an. Wer Passkeys, aber kein TOTP hat, meldet sich nur mit dem Passkey an.
- **Limits:** je Anmeldung fünf Codes, je Adresse fünf in der Minute; nach zehn falschen 15 Minuten Sperre.

## Zweiten Faktor zur Pflicht machen

Unter **Zugänge → Zwei-Faktor-Anmeldung** legt der Inhaber fest, für welche Rollen er Pflicht ist. Wer keinen hat, sieht
nach der Anmeldung nur die Einrichtung; alles andere lehnt der Server ab. Wer sich über den
[OIDC-Anbieter](einbetten.md) anmeldet, braucht keinen eigenen; dafür ist der Anbieter zuständig.

## Telefon und Backup-Codes verloren

Der Inhaber setzt unter **Zugänge** den zweiten Faktor zurück: TOTP, Backup-Codes und Passkeys sind weg, die Sitzungen
enden, im Protokoll steht der Inhaber. Seinen eigenen setzt er mit einem Backup-Code zurück.

??? warning "Notfall: Der Inhaber hat auch keinen Backup-Code"
    Mit dem Eigentümerzugang der Datenbank auf dem Server:

    ```sh
    docker compose exec server bun server/access/emergency-two-factor.ts inhaber@firma.de
    ```

    Das Skript läuft nur mit `MIGRATION_DATABASE_URL` ([getrennte Rollen](absicherung.md#getrennte-datenbankrollen)) und
    steht als `system:notfall` im Protokoll.

TOTP-Geheimnis und Backup-Codes speichert Belegt verschlüsselt mit `BETTER_AUTH_SECRET` und nie im Protokoll, von einem
Passkey nur den öffentlichen Schlüssel. Die [Verfahrensdokumentation](verfahrensdoku.md) nennt je Zugang den zweiten
Faktor und die Pflicht.

## Passwort vergessen { #passwort-vergessen }

Belegt schickt den Link nicht selbst. Der Inhaber setzt ihn zurück:

1. Unter **Zugänge** beim Konto **Passwort zurücksetzen** wählen und bestätigen.
2. Den Link schicken, auf einem Weg deiner Wahl. Belegt zeigt ihn nur einmal.
3. Die Person wählt ihr neues Passwort (mindestens 12 Zeichen).

- **Gültig** 24 Stunden und einmal; ein neuer Link macht alte ungültig.
- **Danach** enden alle Sitzungen; der zweite Faktor bleibt.
- **Protokoll:** wer den Link ausgestellt hat; gespeichert ist nur der Hash des Tokens.
- **Kein Link** für entzogene Zugänge und Konten nur über OIDC.

??? warning "Der Inhaber hat sein Passwort vergessen"
    Nicht in der Oberfläche, sondern mit dem Eigentümerzugang der Datenbank auf dem Server:

    ```sh
    docker compose exec server bun server/access/emergency-password.ts inhaber@firma.de
    ```

    Das Skript läuft nur mit `MIGRATION_DATABASE_URL`, baut den Link aus `BETTER_AUTH_URL`, gibt ihn einmal auf der
    Konsole aus und steht als `system:notfall` im Protokoll.
