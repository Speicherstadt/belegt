---
title: "E-Mail-Benachrichtigungen bei Störungen"
description: >-
  Belegt meldet per Mail fehlgeschlagene Sicherungen, hängende Postfächer, Befunde der Prüfung und ablaufende Fristen, ohne Inhalte.
---

# Benachrichtigungen { #benachrichtigungen }

Belegt meldet sich per Mail, wenn etwas Aufmerksamkeit braucht.

## Einrichten

1. Trag einen SMTP-Server in `.env` ein:

    ```bash
    MAIL_SMTP_URL=smtp://belegt@mail.firma.de:587
    MAIL_SMTP_PASSWORT=…
    MAIL_ABSENDER=belegt@firma.de
    ```

2. Öffne **Benachrichtigungen** (nur der Inhaber) und schalte die Anlässe an oder aus.
3. **Testmail senden** prüft den Versand.

`smtp://` verlangt STARTTLS, `smtps://` (Port 465) TLS von Anfang an. Nur ein Server im eigenen Netz ohne TLS bekommt
`?tls=nein`. Das Passwort steht nur in der Umgebung, nie in Log, Datenbank oder Oberfläche. Ohne `MAIL_SMTP_URL`
verschickt Belegt nichts; die Startseite sagt es dem Inhaber.

## Anlässe

| Anlass | Wann | Vorgabe |
| --- | --- | --- |
| Sicherung | Backup oder Test-Restore fehlgeschlagen, oder seit X Tagen kein erfolgreiches Backup ([Sichern](sicherung.md)) | an, 2 Tage |
| Postfach | seit X Tagen nicht erfolgreich abgerufen oder eine [Aktion](mail-aktionen.md#nach-dem-abholen) fehlgeschlagen | an, 1 Tag |
| Kette | die [tägliche Prüfung](pruefung.md#taegliche-pruefung) meldet Befunde | an |
| Löschung | ein Antrag wartet auf die zweite Person; an Inhaber und Steuerberatung außer dem Antragsteller | an |
| Fristen | wöchentlich: Fristen, die in den nächsten 30 Tagen enden, getrennt nach gesetzlich (danach löschbar) und freiwillig | an |
| Eingang | mehr als N Dokumente warten auf Einordnung | aus, 50 |
| Workflows | Läufe fehlgeschlagen oder [Senden](workflows.md#original-an-adresse-senden) aufgegeben, mit Namen der Workflows | an |

- **Firmenpostfächer:** Zum Anlass Postfach kommt wöchentlich, bis du es bestätigst, ein Hinweis auf neue oder verschwundene [Firmenpostfächer](firmenpostfaecher.md) (nur die Zahl) und wenn die Liste sich nicht abgleichen lässt.
- **Freiwillige Fristen** wie Garantie oder Kündigung sind eine Erinnerung, noch etwas zu tun.

## Was in der Mail steht

- **Empfänger:** der Inhaber und bis zu 20 weitere Adressen.
- **Inhalt:** Zahlen, Namen von Postfächern und Workflows, Archivnummern und ein Link nach Belegt (`BETTER_AUTH_URL`).
- **Nie:** Titel, Dateinamen, Absender oder Text von Dokumenten.
- **Takt:** dieselbe Meldung im selben Zustand höchstens einmal am Tag (Fristen wöchentlich), ein neuer Zustand sofort, nach gescheitertem Versand frühestens nach einer Stunde.
- **Prüfung:** Der Worker prüft alle 15 Minuten, die Kette einmal am Tag.
- **Protokoll:** Jede Mail steht mit Anlass, Empfängern und Betreff unter „Zuletzt gesendet“ und im Protokoll; unveränderbar.
