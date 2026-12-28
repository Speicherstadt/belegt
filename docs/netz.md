---
title: "Docker-Netze und eigene Volumes anpassen"
description: >-
  Subnetz-Konflikte mit VPN oder Router beheben und eigene Ordner für Eingang, Journal-Zertifikat und Sicherung einhängen.
---

# Netze und Volumes

Meist musst du hier nichts tun. Du brauchst die Seite, wenn ein Docker-Netz mit deinem VPN kollidiert oder du eigene
Ordner einhängst.

## Netze der Container { #netze }

Nur `proxy` hat ein festes Subnetz (`172.31.250.0/29`, für Caddy). `default`, `vorschau` und `validator` nimmt Docker
aus seinen Standardbereichen (`172.17.0.0` bis `172.31.255.255`, danach `192.168.0.0/16`).

!!! warning "Ein Konflikt macht den Rechner über das VPN unerreichbar"
    Netze hinter Router oder VPN kennt Docker nicht. Überschneidet sich etwa ein WireGuard-Netz mit einem Docker-Netz,
    gehen Antworten dorthin statt in den Tunnel.

Welche Subnetze Belegt hat:

```bash
docker network inspect -f '{{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}' \
  belegt_default belegt_vorschau belegt_validator belegt_proxy
```

Belegt gibt kein Subnetz vor, denn auch ein festes könnte kollidieren.

### Freien Bereich für alle Netze

In `/etc/docker/daemon.json`, dann `systemctl restart docker`. Neue Netze bekommen je ein `/24` daraus:

```json
{
  "default-address-pools": [
    { "base": "10.123.0.0/16", "size": 24 }
  ]
}
```

### Nur für Belegt

In `compose.override.yml` neben `compose.yml`. Compose liest sie von selbst, und ein neues `compose.yml` beim Update
lässt sie unberührt. Für `vorschau` und `validator` genauso, je eigenes Subnetz (etwa `10.123.1.0/24` und
`10.123.2.0/24`), sonst lehnt Docker das zweite Netz ab.

```yaml
networks:
  default:
    ipam:
      config:
        - subnet: 10.123.0.0/24
```

### Neu anlegen

Bestehende Netze behalten ihr Subnetz, bis Compose sie neu anlegt. `down` entfernt Container und Netze aller Profile;
die Volumes mit Datenbank und Dokumenten bleiben:

```bash
docker compose --profile '*' down
docker compose up -d   # mit den Profilen wie sonst, etwa --profile https
```

### Kollidiert das Netz `proxy`

Dann kommen Subnetz und Adresse von Caddy in `compose.override.yml`. Mit Profil `https` steht dieselbe Adresse als
`BELEGT_TRUSTED_PROXIES=10.124.0.2` in `.env`: nur die Adresse, nicht das Subnetz. Ein eigener Proxy behält seinen
Eintrag.

```yaml
services:
  caddy:
    networks:
      proxy:
        ipv4_address: 10.124.0.2
networks:
  proxy:
    ipam:
      config:
        - subnet: 10.124.0.0/29
          ip_range: 10.124.0.4/30
```

## Eigene Volumes { #eigene-volumes }

Eigene Ordner hängst du in `compose.override.yml` ein. Die Volumes aus `compose.yml` bleiben. Nimm nur, was du brauchst:

```yaml
services:
  # Eingangsordner, mit EINGANG_ORDNER=/var/lib/belegt/eingang in .env
  worker:
    volumes:
      - ./eingang:/var/lib/belegt/eingang
  # STARTTLS für das SMTP-Journal, mit SMTP_TLS_KEY=/tls/key.pem und SMTP_TLS_CERT=/tls/cert.pem in .env;
  # die Dateien muss UID 1000 lesen können
  smtp:
    volumes:
      - ./tls:/tls:ro
  # SSH-Schlüssel für eine Sicherung über sftp
  backup:
    volumes:
      - ~/.ssh:/root/.ssh:ro
  restore:
    volumes:
      - ~/.ssh:/root/.ssh:ro
```

`docker compose config` zeigt, was zusammen gilt.
