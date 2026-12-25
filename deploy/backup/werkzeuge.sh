# shellcheck shell=bash
# Von ablegen, einspielen, pruefen und melden eingebunden: was Belegts Skripte für das gemeinsame Backup-Image teilen.
DOKUMENTE_DIR="${DOKUMENTE_DIR:-/belegt/dokumente}"
BELEGT_APP="${BELEGT_APP:-/app}"
# Keine NOTICE-Zeilen von dropdb --if-exists und pg_restore
export PGOPTIONS="-c client_min_messages=warning"

fail() {
  echo "$*" >&2
  exit 1
}

# Programme von PostgreSQL in der Major-Version des Servers, sonst die im PATH: Ein neueres pg_dump schreibt Befehle,
# die eine ältere Datenbank nicht kennt, ein älteres pg_restore liest keinen neueren Dump.
pg_bin() {
  local major
  major="$(psql -X -At -d "${PGDATABASE:-postgres}" -c "SELECT current_setting('server_version_num')::int / 10000")"
  if [ -x "/usr/lib/postgresql/$major/bin/$1" ]; then echo "/usr/lib/postgresql/$major/bin/$1"; else echo "$1"; fi
}

# Der Zeitplan in Worten, für backup_status und die Verfahrensdokumentation
zeitplan() {
  local days="${RESTORE_CHECK_DAYS:-7}"
  if [ "$days" = 0 ]; then
    echo "täglich um ${BACKUP_TIME:-03:15}, ohne Test-Restore"
  else
    echo "täglich um ${BACKUP_TIME:-03:15}, Test-Restore alle $days Tage"
  fi
}

# Die Prüfung von Belegt (server/pruefung/cli.ts, wie „Prüfung“ mit „Auch alle Dateien prüfen“) gegen die Datenbank $1,
# mit den Originalen unter $2 oder, bei „s3“, im Bucket. Gibt die Zusammenfassung aus, Exit-Code wie die Prüfung.
# Davor ANALYZE: Die Datenbank ist gerade eingespielt, und ein Dump enthält keine Statistik. Ohne sie wählt Postgres bei
# einer Sicherung ohne die Indizes des Audit-Logs einen Weg, der bei einem großen Archiv nicht endet. Scheitert ANALYZE,
# wird trotzdem geprüft: Über die Sicherung sagt das nichts.
belegt_pruefen() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" -c "SET client_min_messages = error" -c ANALYZE ||
    echo "Die Statistik der Datenbank ließ sich nicht sammeln; die Prüfung kann lange dauern." >&2
  local pruefen=(env -u DATABASE_URL PGDATABASE="$1")
  [ "$2" = s3 ] || pruefen+=(DOCUMENTS_DIR="$2" S3_ENDPUNKT=)
  "${pruefen[@]}" bun "$BELEGT_APP/server/pruefung/cli.ts" --text
}
