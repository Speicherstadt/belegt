#!/bin/sh
# Mit der von Compose aufgelösten Konfiguration prüfen, ohne Dienste zu starten.
set -eu
export POSTGRES_PASSWORD=compose-pruefung BETTER_AUTH_SECRET=compose-pruefung BELEGT_SCHLUESSEL=compose-pruefung
export SMB_PASSWORT=
unset BELEGT_VERSION COMPOSE_PROFILES SMB_BIND_ADRESSE SMB_PORT SMB_BENUTZER SMB_SHARE SMB_PROTOCOL

for env in compose.yml deploy/compose.yml; do
  case "$env" in
    compose.yml) image=belegt-smb:lokal ;;
    deploy/compose.yml) image=docker.io/tristanteu/belegt-smb:latest ;;
  esac
  dienste=$(docker compose --env-file /dev/null -f "$env" config --services)
  if printf '%s\n' "$dienste" | grep -qx smb; then exit 1; fi
  printf '%s\n' "$dienste" | grep -qx worker
  docker compose --env-file /dev/null -f "$env" --profile ftp config --services | grep -qx ftp
  docker compose --env-file /dev/null -f "$env" --profile smb config --format json |
    jq -e --arg image "$image" '.services.smb |
      .image == $image and
      .profiles == ["smb"] and
      .environment == {SMB_BENUTZER: "scanner", SMB_PASSWORT: "", SMB_SHARE: "scan", SMB_PROTOCOL: "SMB2"} and
      (.ports | length) == 1 and
      (.ports[0] | .host_ip == "127.0.0.1" and .target == 445 and .published == "445" and .protocol == "tcp") and
      (.volumes | length) == 1 and
      (.volumes[0] | (.source | endswith("/eingang")) and .target == "/eingang" and (.bind.create_host_path // false) == false)' >/dev/null
done
