---
title: "Häufige Probleme im Betrieb lösen"
description: >-
  Server antwortet nicht, Verbindung bricht ab, VPN gestört oder Start schlägt fehl: die Ursachen und Lösungen für den Betrieb von Belegt.
---

# Wenn etwas nicht klappt

## Oberfläche und Proxy

**„Der Server antwortet gerade nicht. Deine Dokumente sind nicht verloren.“** Die Oberfläche erreicht den Server nicht
(Netz, Neustart, Fehler `5xx`). Klick „Erneut versuchen“; die Rohmeldung steht unter „Details“.

**Zugang verweigert, etwa wegen eines ungültigen Sichtbereichs.** An der Stelle steht der Hinweis des Servers.

**„Diese Seite gibt es nicht“.** Die Adresse ist unbekannt. Der Knopf führt ins Archiv; Anmeldung und Seitenleiste
bleiben.

## Große Archive { #grosse-archive }

**Prüfung, Verfahrensdokumentation, Z3-Export oder ZIP brechen hinter dem Proxy ab.** Sie senden erst nach vielen
Sekunden etwas. Belegt hält die Verbindung offen; der Proxy braucht eine passende Wartezeit, bei nginx etwa
`proxy_read_timeout 300s;`.

**Listen und Suche sind nach einem großen Import langsam.** PostgreSQL frischt die Statistik selbst auf (Autovacuum,
nicht abschalten), das dauert einige Minuten. `restore` sammelt sie vor seiner Prüfung. Nach einem Einspielen von Hand:

```bash
docker compose exec postgres psql -U belegt -c ANALYZE belegt
```

## Start und Netz

**Der Rechner ist über das VPN nicht erreichbar.** Ein Docker-Netz überschneidet sich mit dem VPN-Netz:
[Netze der Container](netz.md#netze).

**Der Container des SMTP-Journals startet immer neu.** Der Grund steht in `docker compose logs smtp`.

**`postgres` startet nicht nach dem Update.** Die Daten sind von einer anderen Hauptversion; das Log nennt die Zeile für
`.env`: [PostgreSQL-Hauptversion](update.md#postgres-version).

**„Die Datenbank gehört zu einer neueren Version von Belegt“.** Starte die neuere Version oder spiel die Sicherung von
vor dem Update ein: [Zurück auf die vorige Version](update.md#zurueck).

**Meldet Compose den Server nach dem Update als ungesund,** läuft oft noch die Migration:
[Wenn die Migration dauert](update.md#wenn-die-migration-dauert).
