#!/bin/sh
set -eu

benutzer=${SMB_BENUTZER:-scanner}
freigabe=${SMB_SHARE:-scan}
protokoll=${SMB_PROTOCOL:-SMB2}
: "${SMB_PASSWORT:?SMB_PASSWORT fehlt}"

# Nur Zeichen zulassen, die in smb.conf an dieser Stelle keine Bedeutung haben.
export LC_ALL=C
case "$benutzer" in
  *[!a-z0-9_-]* | [!a-z]*) echo "SMB_BENUTZER: Kleinbuchstaben, Ziffern, - und _, vorn ein Buchstabe" >&2; exit 1 ;;
esac
case "$freigabe" in
  *[!a-z0-9_-]* | [!a-z]* | global | homes | printers)
    echo "SMB_SHARE: einfacher Freigabename, global, homes und printers sind reserviert" >&2; exit 1 ;;
esac
# smbpasswd liest je eine Zeile. LC_ALL=C zählt bei der Längenprüfung Bytes.
case "$SMB_PASSWORT" in
  *[[:cntrl:]]*) echo "SMB_PASSWORT darf keine Steuerzeichen enthalten" >&2; exit 1 ;;
esac
laenge=${#SMB_PASSWORT}
if [ "$laenge" -lt 8 ] || [ "$laenge" -gt 128 ]; then
  echo "SMB_PASSWORT braucht 8 bis 128 Bytes" >&2
  exit 1
fi

case "$protokoll" in
  # Die Samba-Aliasse SMB2 und SMB3 stehen für spätere Dialekte derselben Generation.
  # Siehe https://www.samba.org/samba/docs/4.22/man-html/smb.conf.5.html#SERVERMINPROTOCOL
  SMB2) minimum=SMB2_02; ntlm=ntlmv2-only ;;
  SMB3) minimum=SMB3_00; ntlm=ntlmv2-only ;;
  NT1) minimum=NT1; ntlm=ntlmv1-permitted ;;
  *) echo "SMB_PROTOCOL ist SMB2, SMB3 oder NT1" >&2; exit 1 ;;
esac

# Dieselbe UID/GID wie der Worker. Vorhandene Systemkonten sind keine Scanner-Konten.
konto=$(getent passwd "$benutzer" || :)
case "$konto" in
  "") useradd -u 1000 -g 1000 -d /eingang -M -s /usr/sbin/nologin "$benutzer" ;;
  "$benutzer:x:1000:1000::/eingang:/usr/sbin/nologin") ;;
  *) echo "SMB_BENUTZER ist bereits vergeben" >&2; exit 1 ;;
esac

if ! runuser -u "$benutzer" -- sh -c 'test -r /eingang && test -w /eingang && test -x /eingang'; then
  echo "Der Eingangsordner /eingang muss für UID 1000 lesbar und beschreibbar sein" >&2
  exit 1
fi

sed -e "s/@BENUTZER@/$benutzer/" -e "s/@FREIGABE@/$freigabe/" \
    -e "s/@PROTOKOLL@/$minimum/" -e "s/@NTLM@/$ntlm/" \
    /usr/local/share/smb.conf.in > /etc/samba/smb.conf

# Das Passwort nur über stdin übergeben und aus der Umgebung des Dienstes entfernen.
passwort=$SMB_PASSWORT
unset SMB_PASSWORT
printf '%s\n%s\n' "$passwort" "$passwort" | smbpasswd -s -a "$benutzer"
exec smbd --foreground --no-process-group
