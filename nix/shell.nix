# Werkzeuge aus docs/entwicklung.md: Bun, PostgreSQL, Tesseract und was die Tests sonst brauchen
{
  lib,
  stdenv,
  mkShell,
  writeShellApplication,
  biome,
  bun,
  chromium,
  git,
  jq,
  nodejs,
  openssl,
  postgresql_19,
  tesseract,
  zensical,
  withBrowser ? false,
}:
let
  port = "54329";
  # Eigenes Postgres nur für die Tests, die ihre Datenbanken löschen und neu anlegen
  devPostgres = writeShellApplication {
    name = "dev-postgres";
    runtimeInputs = [ postgresql_19 ];
    text = ''
      cd "$BELEGT_DEV_ROOT"
      if [ ! -d data/postgres ]; then
        initdb --pgdata=data/postgres --username=belegt --pwfile=data/postgres-passwort \
          --auth=scram-sha-256 --encoding=UTF8 --locale=C.UTF-8
        printf 'create database belegt_test;\ncreate database belegt_e2e;\n' |
          postgres --single -D data/postgres postgres > /dev/null
      fi
      echo "Postgres auf 127.0.0.1:${port}, Strg+C beendet es."
      exec postgres -D data/postgres -p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories= \
        -c fsync=off -c synchronous_commit=off -c full_page_writes=off
    '';
  };
in
mkShell {
  packages = [
    biome
    bun
    devPostgres
    git
    jq
    nodejs
    openssl
    postgresql_19
    (tesseract.override {
      enableLanguages = [
        "deu"
        "eng"
        "osd"
      ];
    })
    zensical
  ];

  env = {
    # Das Biome von npm startet unter NixOS nicht
    BIOME_BINARY = lib.getExe biome;
  }
  // lib.optionalAttrs stdenv.hostPlatform.isLinux {
    # Rolldown und Tailwind sind fertige Bibliotheken von npm und suchen libstdc++
    LD_LIBRARY_PATH = lib.makeLibraryPath [ stdenv.cc.cc.lib ];
  }
  // lib.optionalAttrs (withBrowser && stdenv.hostPlatform.isLinux) {
    PW_CHROMIUM_PATH = lib.getExe chromium;
  };

  shellHook = ''
    export BELEGT_DEV_ROOT=$(git rev-parse --show-toplevel)
    if [ ! -s "$BELEGT_DEV_ROOT/data/postgres-passwort" ]; then
      (umask 077; mkdir -p "$BELEGT_DEV_ROOT/data"; od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > "$BELEGT_DEV_ROOT/data/postgres-passwort")
    fi
    belegt_dev_db="postgres://belegt:$(cat "$BELEGT_DEV_ROOT/data/postgres-passwort")@127.0.0.1:${port}"
    export TEST_DATABASE_URL="$belegt_dev_db/belegt_test" E2E_DATABASE_URL="$belegt_dev_db/belegt_e2e"
    unset belegt_dev_db
  '';
}
