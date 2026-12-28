---
title: "Scanner anbinden: Ordner, FTP und SMB"
description: >-
  Netzwerkscanner direkt ins Archiv scannen lassen: Eingangsordner, FTP- oder SMB-Freigabe einrichten und Stapel mit Trennblättern teilen.
---

# Scannen

Ein Netzwerkscanner legt seine PDFs in den [Eingangsordner](eingang.md#eingangsordner); von dort nimmt der Worker jede
fertige Datei ins Archiv. Belegt kann Dateien über [FTP](#ftp-einrichten) oder [SMB](#smb-einrichten) empfangen.

> [!WARNING]
> Nur im eigenen Netz: FTP überträgt Passwort und Dateien ohne Verschlüsselung. Gib die Ports 21 und 30000–30009 nie
> ins Internet frei, sondern nur im LAN, in dem der Scanner steht. Kann der Scanner FTPS („FTP over TLS“, „SSL/TLS“),
> schalte es mit `FTP_TLS` ein.

Eine FTP-Kurzanleitung steht in Belegt unter Quellen › Scannen als Karte „Scanner anbinden“.

## FTP einrichten { #ftp-einrichten }

Für „Scan to FTP“ nutzt Belegt [vsftpd](https://security.appspot.com/vsftpd.html) im Profil `ftp`.

1. Den Eingangsordner anlegen und beim Worker einhängen, wie unter [Zusatzdienste](dienste.md#eingangsordner) beschrieben
   (`mkdir eingang && sudo chown 1000 eingang`, den Ordner in `compose.override.yml` einhängen,
   `EINGANG_ORDNER=/var/lib/belegt/eingang`).
2. In `.env` den Zugang für den Scanner setzen:

    ```bash
    FTP_BENUTZER=scanner
    FTP_PASSWORT=…            # mindestens 8 Zeichen, etwa openssl rand -hex 12
    FTP_PASV_ADRESSE=192.168.1.20
    ```

    `FTP_PASV_ADRESSE` ist die Adresse des Rechners mit Belegt im LAN. Im passiven Modus nennt der FTP-Server dem
    Scanner diese Adresse und einen Port aus 30000–30009 für die Daten; ohne sie bricht das Senden ab.
3. Starten:

    ```bash
    docker compose --profile ftp up -d
    ```

Der Dienst nimmt Port 21 (anders mit `FTP_PORT`) und die Ports 30000–30009 an. Er kennt nur den einen Benutzer, der in
den Eingangsordner eingesperrt ist und dort als UID 1000 schreibt, damit der Worker aufgenommene Dateien entfernen
darf. Herunterladen geht nicht, Punktdateien lehnt er ab. Jede Übertragung steht mit Dateiname im Log (`docker compose logs ftp`), das Passwort
nie.

**FTPS:** `FTP_TLS=an` erlaubt TLS, `FTP_TLS=pflicht` verlangt es für Anmeldung und Daten. Ohne eigenes Zertifikat
(PEM mit Schlüssel und Zertifikat, eingehängt unter `/etc/ssl/private/belegt-ftp.pem`) erzeugt der Dienst beim Start
ein selbst signiertes; der Scanner muss es dann annehmen, oft unter „Zertifikat prüfen: aus“.

Ein Unterordner als Zielordner wird mit `EINGANG_ORDNER_TAGS=true` zum Tag, etwa ein eigenes Profil `Steuer` für Belege
zur Steuer. Stapel mit [Trennblättern](eingang.md#trennblätter) teilt der Worker wie jede andere Datei.

## Brother MFC: Scan to FTP { #brother }

Die Namen der Menüs unterscheiden sich je nach Modell und Firmware ein wenig; so geht es bei aktuellen MFC-Geräten:

1. Die Web-Oberfläche des Geräts öffnen: seine Adresse im Browser, anmelden mit dem Kennwort des Geräts (steht oft
   unten auf dem Gerät, „Pwd“).
2. **Scannen** › **Scannen an FTP/SFTP/Netzwerk** (oder „Scan to FTP/SFTP/Network/SharePoint“): bei einem freien
   Profil **FTP** wählen und senden.
3. **Scannen** › **Profil Scannen an FTP/SFTP/Netzwerk** › das Profil öffnen und eintragen:

    | Feld | Wert |
    | --- | --- |
    | Profilname | etwa `Belegt`; so erscheint es am Gerät |
    | Host-Adresse | die Adresse aus `FTP_PASV_ADRESSE`, etwa `192.168.1.20` |
    | Port-Nummer | `21` (oder `FTP_PORT`) |
    | Benutzername, Kennwort | `FTP_BENUTZER` und `FTP_PASSWORT` |
    | Zielordner | `/` für den Eingangsordner selbst oder ein Unterordner wie `Steuer` |
    | Passiver Modus | **Ein** |
    | Dateityp | **PDF** (mehrseitig); PDF/A geht auch, „Sicheres PDF“ mit Kennwort nicht, denn Belegt kann es nicht lesen |
    | Auflösung | 300 dpi in Farbe oder Graustufen, für die Texterkennung |
    | Dateiname | frei; Brother hängt Datum und Zähler an, gleiche Namen überschreiben sich also nicht |

4. **Senden** und am Gerät **Scannen** › **an FTP** › Profil „Belegt“ wählen. Nach wenigen Sekunden liegt das
   Dokument im Eingang von Belegt.

Kommt nichts an: `docker compose logs ftp` zeigt, ob sich der Scanner angemeldet hat (`OK LOGIN`) und was er gesendet
hat (`OK UPLOAD`); `docker compose logs worker` zeigt, was der Worker aufgenommen hat. „Verbindungsfehler“ am Gerät nach
erfolgreicher Anmeldung heißt fast immer: `FTP_PASV_ADRESSE` fehlt oder stimmt nicht, oder eine Firewall auf dem Rechner
sperrt 30000–30009.

## SMB einrichten { #smb-einrichten }

Wähle am Gerät „Scan to SMB“ oder „In Netzwerkordner scannen“, um direkt in den Eingangsordner zu senden.

1. Lege neben `compose.yml` den Ordner `eingang` an. Richte beim Worker den Mount und `EINGANG_ORDNER` wie unter
    [Zusatzdienste](dienste.md#eingangsordner) ein. Beide Dienste müssen denselben Ordner auf dem Host einhängen.

    Nutzt du einen anderen Host-Ordner, ändere die Quelle des Mounts bei beiden Diensten. Auf Linux braucht UID 1000
    Lese- und Schreibrechte im Ordner, damit Scanner und Worker neue Dateien ablegen und der Worker sie nach der
    Aufnahme entfernen kann.
2. Setze in `.env` die LAN-Adresse des Belegt-Rechners als `SMB_BIND_ADRESSE` und ein eigenes `SMB_PASSWORT`. Erzeuge es
    etwa mit `openssl rand -hex 16`. Es braucht 8 bis 128 Bytes ohne Steuerzeichen.

    Setze Sonderzeichen wie `$` oder `#` in einfache Anführungszeichen. Ohne Bind-Adresse veröffentlicht Docker den Port
    auf `127.0.0.1`. Bei Docker Engine vor Version 28 konnte der Port trotzdem im selben Netzsegment erreichbar sein.

    Optional sind `SMB_BENUTZER` (Vorgabe `scanner`), `SMB_SHARE` (`scan`) und `SMB_PORT` (`445`). Namen beginnen mit
    einem Kleinbuchstaben und dürfen Kleinbuchstaben, Ziffern, Bindestrich und Unterstrich enthalten. Die Freigabenamen
    `global`, `homes` und `printers` sind reserviert.
3. Starte den Dienst mit `docker compose --profile smb up -d`.
4. Trage am Gerät die LAN-Adresse, den Port und die Freigabe ein. Erwartet das Gerät einen ganzen Pfad, lautet er zum
    Beispiel `\\192.168.1.20\scan`. Melde dich mit `SMB_BENUTZER` (oder `scanner`) und `SMB_PASSWORT` an und sende eine
    Testseite als PDF.

    Manche Geräte unterstützen nur den Standardport 445.

Der Scanner kann im Eingangsordner Dateien ablegen, umbenennen und löschen und den Ordner auflisten. Verwende ein
eigenes Konto nur dafür. Den Fehlerordner `fehler/` sieht das Scanner-Konto nicht.

> [!WARNING]
> Anders als beim FTP-Dienst geht über SMB auch das Herunterladen: Wer das Scanner-Konto kennt, kann wartende Dateien
> bis zur Aufnahme lesen oder ändern, auch solche aus anderen Eingangswegen.
> Nutze SMB deshalb nur im Heimnetz und mit eigenem Passwort.

Kommt nichts an, prüfe LAN-Adresse, Port und Kennwort. Startfehler meldet `docker compose logs smb`, die Aufnahme
`docker compose logs worker`. Ist Port 445 auf dem Belegt-Rechner schon belegt, nutze eine vorhandene Freigabe für den
Eingangsordner oder wähle mit `SMB_PORT` einen anderen Port, den dein Scanner unterstützt.

Bleibt die Datei liegen, prüfe den Worker-Mount, `EINGANG_ORDNER`, die Ordnerrechte und den Unterordner `fehler/` auf
dem Host. Falls dein Scanner unter einem temporären Namen schreiben kann, nutze das. Der Worker lässt etwa `beleg.part`
liegen.

Lass den Scanner die Datei erst nach der vollständigen Übertragung in `beleg.pdf` umbenennen. Bei direktem Schreiben
unter dem endgültigen Namen kann Belegt nach einer längeren Übertragungspause einen unvollständigen Scan aufnehmen.

### Ältere Scanner { #smb1 }

Ohne `SMB_PROTOCOL` ist SMB2 die kleinste zugelassene Version. Für SMB3 als Mindestversion setze `SMB_PROTOCOL=SMB3`.
Wenn ein älterer Scanner wie der HP Color LaserJet MFP M477fdn mit SMB2 nicht verbindet, prüfe zuerst Firmware und
SMB-Einstellungen am Gerät.

Falls nur SMB1 funktioniert, setze in `.env` ausdrücklich `SMB_PROTOCOL=NT1` und starte den Dienst mit `docker compose
--profile smb up -d` erneut. NetBIOS ist ausgeschaltet. Nutze die IP-Adresse und den angegebenen TCP-Port.

> [!WARNING]
> SMB darf nie direkt aus dem Internet erreichbar sein. Gib den Port am Router nicht frei und erlaube den Zugriff
> per Firewall nur aus dem Netz des Scanners. SMB1 hat veraltete Anmeldeverfahren und kann den Verkehr nicht
> verschlüsseln.
>
> Aktiviere NT1 nur, wenn das Gerät es braucht, und nur in einem vertrauenswürdigen, möglichst
> getrennten lokalen Netz.

## Andere Scan-Wege

Ein NAS oder eine vorhandene Freigabe kann den Eingangsordner ebenfalls bereitstellen. Ohne Scanner im Netz lädst du
Scans in der Oberfläche hoch oder teilst sie vom Handy an Belegt ([Dokumente und Mails](eingang.md#unterwegs-mit-dem-handy)).
