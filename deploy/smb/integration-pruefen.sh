#!/bin/sh
# Gegen den CI-Stack mit Testdatenbank und gemeinsamem Eingangsordner prüfen.
set -eu

export SMB_PORT=1445 SMB_BIND_ADRESSE=127.0.0.1 SMB_BENUTZER=scan_test SMB_SHARE=scan-test SMB_PROTOCOL=SMB2
SMB_PASSWORT="$(openssl rand -hex 16)"'!#$%: &'
export SMB_PASSWORT
ziel="//127.0.0.1/$SMB_SHARE"
ordner=/var/lib/belegt/eingang
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
printf 'username = %s\npassword = %s\n' "$SMB_BENUTZER" "$SMB_PASSWORT" > "$temp/zugang"
printf 'username = %s\npassword = falsch\n' "$SMB_BENUTZER" > "$temp/falsch"
# Irgendein PDF der Demo: Die Dateinamen wechseln mit jeder Aufnahme (e2e/demo-aufnahme.ts)
set -- demo/dateien/*.pdf
cp "$1" "$temp/scan.pdf"

client() { smbclient -p "$SMB_PORT" -t 5 "$@"; }
smb() { client "$ziel" -A "$temp/zugang" "$@"; }
anmeldung() {
  for i in $(seq 1 30); do
    if smb "$@" -c quit >/dev/null 2>&1; then return; fi
    sleep 1
  done
  smb "$@" -c quit
}
verweigert() {
  muster=$1
  shift
  if ausgabe=$("$@" 2>&1); then
    echo "SMB-Prüfung fehlgeschlagen: Erwartet wurde $muster" >&2
    exit 1
  fi
  if ! printf '%s\n' "$ausgabe" | grep -E "$muster"; then
    printf '%s\n' "$ausgabe" >&2
    exit 1
  fi
}
startfehler() {
  muster=$1
  shift
  verweigert "$muster" docker compose --profile smb run --rm -T --no-deps "$@" smb
}
q() { docker compose exec -T postgres psql -U belegt -d belegt -XAtc "$1"; }
worker() { docker compose exec -T worker "$@"; }

docker compose --profile smb build smb
startfehler 'SMB_PASSWORT fehlt' -e SMB_PASSWORT=
startfehler 'SMB_PASSWORT braucht' -e SMB_PASSWORT=kurz
startfehler 'SMB_PASSWORT darf keine Steuerzeichen' -e "SMB_PASSWORT=$(printf 'erstezeile\nzweitezeile')"
startfehler 'SMB_BENUTZER ist bereits vergeben' -e SMB_BENUTZER=root
startfehler 'SMB_BENUTZER: Kleinbuchstaben' -e 'SMB_BENUTZER=scanner test'
startfehler 'SMB_SHARE: einfacher Freigabename' -e SMB_SHARE=global
startfehler 'SMB_SHARE: einfacher Freigabename' -e SMB_SHARE=homes
startfehler 'SMB_SHARE: einfacher Freigabename' -e 'SMB_SHARE=scan]'
startfehler 'SMB_PROTOCOL ist' -e SMB_PROTOCOL=auto

docker compose --profile smb up -d --no-deps smb
anmeldung -m SMB2_02 --option='client min protocol=SMB2_02'
verweigert 'NT_STATUS_(LOGON_FAILURE|ACCESS_DENIED)' client "$ziel" -N -U % -c ls
verweigert 'NT_STATUS_LOGON_FAILURE' client "$ziel" -A "$temp/falsch" -c ls
verweigert 'NT_STATUS_BAD_NETWORK_NAME' client //127.0.0.1/homes -A "$temp/zugang" -c ls
verweigert '[Pp]rotocol negotiation.*failed' smb -m NT1 --option='client min protocol=NT1' -c ls
worker sh -c 'mkdir -p "$1/fehler"; ln -sf /etc/hostname "$1/verknuepfung"' sh "$ordner"
verweigert 'NT_STATUS_(OBJECT_NAME_NOT_FOUND|ACCESS_DENIED|OBJECT_PATH_NOT_FOUND)' smb -c 'cd fehler'
verweigert 'NT_STATUS_(STOPPED_ON_SYMLINK|OBJECT_NAME_NOT_FOUND|ACCESS_DENIED|OBJECT_PATH_NOT_FOUND)' smb -c "get verknuepfung $temp/ausserhalb"

# Viele Scanner prüfen das Ziel: Testdatei schreiben, Ordner auflisten, Testdatei löschen.
smb -c "put $temp/scan.pdf scanner-test.part"
smb -c ls | grep -q 'scanner-test\.part'
smb -c 'del scanner-test.part'
worker test ! -e "$ordner/scanner-test.part"

# Den temporären Upload kann UID 1000 lesen und löschen. Nach dem Umbenennen archiviert Belegt die Datei.
smb -c "put $temp/scan.pdf smb-test.part"
worker cat "$ordner/smb-test.part" | cmp "$temp/scan.pdf" -
smb -c "put $temp/scan.pdf smb-loeschen.part"
worker rm "$ordner/smb-loeschen.part"
sleep 11
test "$(q "SELECT count(*) FROM dokumente WHERE dateiname IN ('smb-test.part', 'smb-test.pdf')")" = 0
smb -c 'rename smb-test.part smb-test.pdf'
for i in $(seq 1 60); do
  test "$(q "SELECT count(*) FROM dokumente WHERE quelle = 'ordner' AND dateiname = 'smb-test.pdf'")" = 1 &&
    worker test ! -e "$ordner/smb-test.pdf" && break
  sleep 2
done
test "$(q "SELECT count(*) FROM dokumente WHERE quelle = 'ordner' AND dateiname = 'smb-test.pdf'")" = 1
worker test ! -e "$ordner/smb-test.pdf"

SMB_PROTOCOL=NT1 docker compose --profile smb up -d --no-deps smb
anmeldung -m NT1 --option='client min protocol=NT1'
smb -m NT1 --option='client min protocol=NT1' -c ls
smb -m SMB3 -c ls
SMB_PROTOCOL=SMB3 docker compose --profile smb up -d --no-deps smb
anmeldung -m SMB3_00 --option='client min protocol=SMB3_00'
verweigert '[Pp]rotocol negotiation.*failed' smb -m SMB2 -c ls
docker compose --profile smb stop smb
