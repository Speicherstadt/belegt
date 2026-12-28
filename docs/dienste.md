---
title: "Zusatzdienste: Ordner, Office, E-Rechnung"
description: >-
  Eingangsordner, Office-Ansicht mit Gotenberg, E-Rechnungs-Prüfung mit KoSIT, Texterkennung und Upload für den Paperless-Umzug einschalten.
---

# Zusatzdienste einschalten

Die Texterkennung ist schon an. Die übrigen Dienste sind optional. Du schaltest ihn mit einem Profil oder einer Einstellung in `.env` ein.

| Dienst | Ohne ihn |
| --- | --- |
| [Eingangsordner](#eingangsordner) | kein Aufnehmen aus einem Ordner |
| [Office-Ansicht](#ansicht-für-office-dateien) | Office-Dateien nur zum Herunterladen |
| [E-Rechnungen prüfen](#erechnung-pruefen) | erkannt, aber nicht geprüft |
| [Texterkennung](#texterkennung) | Scans ohne Text (nur ohne Tesseract) |

## Eingangsordner { #eingangsordner }

Für Scanner oder eine Freigabe:

1. Leg neben `compose.yml` den Ordner an und gib ihn UID 1000, denn der Worker entfernt aufgenommene Dateien:

    ```bash
    mkdir eingang && sudo chown 1000 eingang
    ```

2. Häng ihn in [`compose.override.yml`](netz.md#eigene-volumes) beim Worker ein.
3. Setz in `.env` `EINGANG_ORDNER=/var/lib/belegt/eingang` und starte mit `docker compose up -d`.

- **Was dort ankommt:** [Eingangsordner](eingang.md#eingangsordner). Fehler stehen in `docker compose logs worker`.
- **Stapel:** [Trennblätter](eingang.md#trennblätter) teilt der Worker; eigener Code mit `TRENNBLATT_CODE`.
- **Tags:** Mit `EINGANG_ORDNER_TAGS=true` werden Unterordner zu Tags.
- **Netzwerkscanner:** Die Profile `ftp` und `smb` lassen sie in denselben Ordner schreiben ([Scannen](scannen.md)).

## Ansicht für Office-Dateien

```bash
docker compose --profile vorschau up -d
```

Setz `VORSCHAU_URL=http://gotenberg:3000` in `.env`. Der Worker schickt Word, Excel, PowerPoint, OpenDocument und RTF an
[Gotenberg](https://gotenberg.dev) und legt das PDF als [Ansicht](e-rechnungen.md#ansicht-von-office-dateien) ab.

- **Abschottung:** LibreOffice läuft im eigenen Container im Netz `vorschau` ohne Internet, weil es fremde Dateien öffnet.
- **Nicht erreichbar:** Der Worker versucht es später. Ältere Dateien bekommen ihre Ansicht nachträglich.
- **Zeitlimit:** Überschreitet eine Datei Gotenbergs `--api-timeout` (Vorgabe 30 Sekunden), bekommt sie keine Ansicht.

## E-Rechnungen prüfen { #erechnung-pruefen }

```bash
docker compose --profile validator up -d
```

Setz `VALIDATOR_URL=http://validator:8080` in `.env`. Der Worker schickt das XML jeder erkannten E-Rechnung an den
[Validator der KoSIT](https://github.com/itplr-kosit/validator) mit der
[Konfiguration für XRechnung](https://github.com/itplr-kosit/validator-configuration-xrechnung) (Image
`tristanteu/belegt-validator`, aus `deploy/validator`).

- **Geprüft:** XRechnung in UBL und CII, EN 16931 ohne XRechnung. ZUGFeRD unter EN 16931 (etwa BASIC WL) gilt als ungültig, weil kein Szenario passt.
- **Ergebnis:** auf der [Seite des Dokuments](e-rechnungen.md).
- **Abschottung:** Netz `validator` ohne Internet, weil er fremde Dateien liest.
- **Nicht erreichbar:** später erneut. Ältere E-Rechnungen prüft er nachträglich.
- **Scheitert der gesunde Dienst** an einer Datei (Fehler 500, Zeitlimit, Bericht über 32 MB), gilt sie als ungültig mit diesem Grund.

## Texterkennung { #texterkennung }

Das Image bringt Tesseract mit Deutsch und Englisch mit.

- **Andere Sprachen:** Paket `tesseract-ocr-<sprache>` im Containerfile ergänzen und `OCR_SPRACHEN` setzen (etwa `deu+eng+fra`).
- **Ohne Tesseract** (etwa `bun server/worker.ts` auf einem Rechner ohne das Programm) bleiben Scans ohne Text; kommt es dazu, liest der Worker sie nach.
- **[Durchsuchbares PDF](dokument.md#durchsuchbares-pdf):** PDF/A-2b je Scan mit Text. Kostet etwa so viel Rechenzeit wie die Texterkennung und in der Datenbank etwa den Platz des Scans.
- **Abschalten:** `ARCHIVFASSUNG=false`; vorhandene Fassungen bleiben.

## Upload für den Umzug aus Paperless-ngx

Ein hochgeladener Export liegt bis zum Ende des Imports im Importordner (`IMPORT_ORDNER`, im Image
`/var/lib/belegt/import`, im Volume der Dokumente).

- **Platz:** für das ganze ZIP, höchstens `IMPORT_MAX_GB` (Vorgabe 20).
- **Reverse Proxy:** muss so große Uploads durchlassen, bei nginx etwa `client_max_body_size 20g;` für `/api/paperless/export`.
- **Ablauf:** [Von Paperless-ngx zu Belegt](umzug.md).
