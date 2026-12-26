---
title: "NixOS"
description: >-
  Belegt mit dem Flake aus dem Repository unter NixOS betreiben: neben einem vorhandenen PostgreSQL, ohne Netzzugang,
  mit einem Dienst, der Datenbank und Originale für restic ablegt.
---

# NixOS

Das Repository ist ein Flake mit Paket, NixOS-Modul und Entwicklungsumgebung (`nix develop`). Das Modul startet Server
und Worker ohne Container neben dem PostgreSQL des Rechners.

## Einrichten

```nix
{
  inputs.belegt.url = "github:Speicherstadt/belegt";

  # in der Konfiguration des Rechners
  imports = [ inputs.belegt.nixosModules.default ];

  services.belegt = {
    enable = true;
    url = "https://belegt.example.de";
    environmentFile = "/run/secrets/belegt.env";
    backup.enable = true;
  };
}
```

In `environmentFile` stehen `BETTER_AUTH_SECRET` (`openssl rand -hex 32`) und `BELEGT_SCHLUESSEL`
(`openssl rand -base64 32`), etwa aus sops-nix oder agenix. Sichere die Datei an einem zweiten Ort: Ohne
`BELEGT_SCHLUESSEL` lassen sich Postfach-Passwörter aus einer Sicherung nicht entschlüsseln.

Den Einrichtungscode für das erste Konto zeigt `journalctl -u belegt-server`. Weitere
[Einstellungen](entwicklung.md#einstellungen) kommen in `services.belegt.settings`, geheime in `environmentFile`.

**PostgreSQL:** Läuft schon eines (ab Version 16), legt das Modul darin nur die Datenbank `belegt` und die Rollen
`belegt` (Eigentümer) und `belegt_app` (App) an, sonst schaltet es eines ein. Beide melden sich über den Unix-Socket ohne
Passwort an und kommen an keine Datenbank anderer Dienste. Die Hauptversion legst du mit `services.postgresql.package`
fest.

## Reverse Proxy

Belegt lauscht nur auf `127.0.0.1` (`services.belegt.port`, Vorgabe 3000). Für nginx:

```nix
services.nginx.virtualHosts."belegt.example.de" = {
  enableACME = true;
  forceSSL = true;
  locations."/" = {
    proxyPass = "http://127.0.0.1:3000";
    recommendedProxySettings = true;
    extraConfig = ''
      client_max_body_size 110m;
      proxy_read_timeout 300s;
      add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'self'" always;
    '';
  };
};
```

Die `Content-Security-Policy` hält auch die Oberfläche im Browser davon ab, Daten im Hintergrund an andere Server zu
schicken.

## Was die Dienste dürfen { #sandbox }

- **Netz:** keins. Server und Worker erreichen weder Internet noch LAN noch andere Dienste auf `localhost`.
- **Dateien:** nur die eigenen Pakete, `/var/lib/belegt` und der Socket von PostgreSQL.
- **Rechte:** kein root, keine Capabilities, begrenzter Arbeitsspeicher (`MemoryMax`, Vorgabe 6 GB je Dienst).

Postfächer, Webhooks, Benachrichtigungen per Mail, OIDC und S3 brauchen ein Ziel im Netz. Gib genau diese Adressen frei:

```nix
services.belegt.allowedAddresses = [ "192.0.2.25" ];
networking.hosts."192.0.2.25" = [ "imap.example.de" ];
```

Damit laufen Server und Worker im Netz des Rechners: Sie erreichen die genannten Adressen und alle Dienste auf
`localhost`. Der Eintrag in `networking.hosts` erspart die Freigabe eines DNS-Servers, über den Daten abfließen könnten.

SMTP-Journal, FTP, SMB und den Eingangsordner richtet das Modul nicht ein.

## Sichern

`belegt-backup.service` legt alles in einem Ordner ab, `services.belegt.backup.directory` (Vorgabe
`/var/backup/belegt`): den Dump der Datenbank mit Prüfsumme in `stand/`, die Originale in `originale/`. Der Dienst hat
keinen Zeitplan. Mach ihn zur Voraussetzung deines Backups; scheitert er, läuft es nicht:

```nix
systemd.services.restic-backups-woechentlich = {
  requires = [ "belegt-backup.service" ];
  after = [ "belegt-backup.service" ];
};
services.restic.backups.woechentlich.paths = [ "/var/backup/belegt" ];
```

Der Ordner braucht so viel Platz wie die Originale noch einmal. Mit S3 enthält er nur die Datenbank; `S3_ENDPUNKT` muss
dafür in `settings` stehen. Die Einträge des Zugriffsprotokolls fehlen wie beim [Backup-Container](betrieb.md#sichern).
Belegt erfährt von diesem Backup nichts: Startseite und „Prüfung“ zeigen keinen Stand der Sicherung, und einen
Test-Restore gibt es nicht. Beschreibe die Sicherung unter Verfahrensdokumentation › Angaben.

**Wiederherstellen:** den Ordner aus dem Backup an dieselbe Stelle zurückholen, dann als root:

```bash
restic restore latest --target / --include /var/backup/belegt
belegt-restore
```

Der Befehl hält Belegt an, prüft den Stand (Hash-Kette, Siegel, jedes Original) und ersetzt Datenbank und Originale nur,
wenn alles stimmt.

## Entwickeln

`nix develop` bringt Bun, PostgreSQL, Tesseract und Biome mit, `nix develop .#e2e` dazu Chromium für Playwright.
`dev-postgres` startet eine eigene Testdatenbank unter `data/`; `TEST_DATABASE_URL` und `E2E_DATABASE_URL` zeigen schon
darauf. Die Tests der Backup-Skripte brauchen `/bin/bash`, das NixOS nicht mitbringt (etwa mit `services.envfs.enable`).
`nix flake check` baut das Paket und prüft Sandbox, Sichern und Wiederherstellen in VMs.
