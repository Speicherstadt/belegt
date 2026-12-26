# NixOS-Modul: Belegt neben dem PostgreSQL des Rechners (docs/nixos.md).
#
# Das Modul vertraut Belegt nicht. Alles, was Code aus diesem Repository oder aus npm ausführt, läuft ohne root, ohne
# Netz (außer allowedAddresses), in einem leeren Wurzelverzeichnis (confinement) und kommt in Postgres nur an die eigene
# Datenbank. Zwei Benutzer, damit die App die Sperren in der Datenbank nicht abschalten kann:
#   belegt      Eigentümer der Datenbank: Migrationen, Ablegen, Einspielen
#   belegt_app  Server und Worker
self:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.belegt;
  inherit (lib) mkOption types;

  owner = "belegt";
  app = "belegt_app";
  database = "belegt";
  stateDir = "/var/lib/belegt";
  documents = "${stateDir}/dokumente";
  # Nur belegt-restore legt sie an: Ein versehentliches „systemctl start belegt-restore.service“ ersetzt nichts
  restoreFlag = "/run/belegt-restore-bestaetigt";

  bun = lib.getExe cfg.package.passthru.bun;
  root = "${cfg.package}/share/belegt";
  tesseract = pkgs.tesseract.override {
    # Ohne eng startet Tesseract nicht; osd erkennt die Ausrichtung
    enableLanguages = lib.unique (
      cfg.ocrLanguages
      ++ [
        "eng"
        "osd"
      ]
    );
  };

  postgres = config.services.postgresql;
  databaseUrl =
    role:
    "postgres://${role}@localhost/${database}?host=/run/postgresql&port=${toString postgres.settings.port}";
  # Für psql, pg_dump und pg_restore
  libpq = {
    PGHOST = "/run/postgresql";
    PGPORT = toString postgres.settings.port;
    PGUSER = owner;
    PGDATABASE = database;
  };

  isolated = cfg.allowedAddresses == [ ];

  environment = {
    NODE_ENV = "production";
    HOME = stateDir;
    TZ = if config.time.timeZone != null then config.time.timeZone else "Europe/Berlin";
    TZDIR = "${pkgs.tzdata}/share/zoneinfo";
    PORT = toString cfg.port;
    BETTER_AUTH_URL = cfg.url;
    DATABASE_URL = databaseUrl app;
    DOCUMENTS_DIR = documents;
    IMPORT_ORDNER = "${stateDir}/import";
    OCR_SPRACHEN = lib.concatStringsSep "+" cfg.ocrLanguages;
    # Reverse Proxy und socket-proxyd laufen auf diesem Rechner
    BELEGT_TRUSTED_PROXIES = "127.0.0.1,::1";
  }
  // lib.mapAttrs (_: v: if lib.isBool v then lib.boolToString v else toString v) cfg.settings;

  sandbox = user: {
    User = user;
    Group = "belegt";
    UMask = "0027";
    NoNewPrivileges = true;
    CapabilityBoundingSet = "";
    AmbientCapabilities = "";
    PrivateTmp = true;
    PrivateIPC = true;
    ProtectClock = true;
    ProtectHostname = true;
    ProtectKernelLogs = true;
    ProtectProc = "invisible";
    LockPersonality = true;
    RemoveIPC = true;
    RestrictNamespaces = true;
    RestrictRealtime = true;
    RestrictSUIDSGID = true;
    RestrictAddressFamilies = [
      "AF_UNIX"
      "AF_INET"
      "AF_INET6"
    ];
    SystemCallArchitectures = "native";
    SystemCallFilter = [
      "@system-service"
      "~@privileged"
    ];
    SystemCallErrorNumber = "EPERM";
    BindReadOnlyPaths = [ "/run/postgresql" ];
    # Andere Dienste des Rechners gehen vor
    CPUWeight = lib.mkDefault 50;
    IOWeight = lib.mkDefault 50;
    MemoryMax = lib.mkDefault "6G";
    MemorySwapMax = lib.mkDefault "1G";
    TasksMax = lib.mkDefault 512;
    OOMScoreAdjust = lib.mkDefault 500;
  };

  # Ohne allowedAddresses ein leerer Netz-Namensraum: kein Internet, kein LAN, keine anderen Dienste auf localhost
  offline.PrivateNetwork = true;
  network =
    if isolated then
      offline
    else
      {
        IPAddressDeny = "any";
        IPAddressAllow = [ "localhost" ] ++ cfg.allowedAddresses;
        BindReadOnlyPaths = [
          "/run/postgresql"
          "/etc/hosts"
          "-/etc/resolv.conf"
        ];
      };

  confinement = packages: {
    enable = true;
    packages = [ pkgs.tzdata ] ++ packages;
  };

  afterDatabase = {
    requires = [ "postgresql.target" ];
    after = [ "postgresql.target" ];
  };

  appService =
    description: script: extra:
    lib.mkMerge [
      {
        inherit description environment;
        wantedBy = [ "multi-user.target" ];
        requires = [
          "postgresql.target"
          "belegt-migrate.service"
        ];
        after = [
          "postgresql.target"
          "belegt-migrate.service"
        ];
        # Kindprozesse für fremde Dateien startet Belegt als „bun“ aus PATH
        path = [
          cfg.package.passthru.bun
          tesseract
        ];
        confinement = confinement [
          cfg.package
          tesseract
          pkgs.coreutils
        ];
        serviceConfig = sandbox app // {
          ExecStart = "${bun} --no-install ${script}";
          WorkingDirectory = root;
          EnvironmentFile = cfg.environmentFile;
          StateDirectory = [
            "belegt"
            "belegt/dokumente"
            "belegt/import"
          ];
          StateDirectoryMode = "0750";
          Restart = "always";
          RestartSec = 5;
        };
      }
      { serviceConfig = network; }
      extra
    ];

  dump = pkgs.writeShellApplication {
    name = "belegt-backup-dump";
    runtimeInputs = [
      postgres.finalPackage
      pkgs.bash
      pkgs.coreutils
      pkgs.rsync
    ];
    text = ''
      ziel=${lib.escapeShellArg cfg.backup.directory}
      neu="$ziel/.stand.neu"
      rm -rf "$neu"
      mkdir "$neu"
      # Dump, Prüfsumme und Ort der Originale wie im Backup-Image. Erst die Datenbank, dann die Originale: So liegt zu
      # jedem Dokument im Dump auch seine Datei bereit.
      bash ${root}/deploy/backup/ablegen "$neu"
      if [ "$(cat "$neu/dokumente")" != s3 ]; then
        # Nur Dateien und Ordner, keine Verknüpfungen; bestätigte Löschungen verschwinden auch hier.
        # 24: Eine Datei verschwand während des Laufs, etwa durch eine Löschung
        rc=0
        rsync --recursive --times --delete --exclude='*.tmp' --exclude=/.restore \
          "$DOKUMENTE_DIR/" "$ziel/originale/" || rc=$?
        [ "$rc" = 0 ] || [ "$rc" = 24 ] || exit "$rc"
        echo /originale > "$neu/dokumente"
      fi
      rm -rf "$ziel/stand"
      mv "$neu" "$ziel/stand"
    '';
  };

  # Aufruf durch root; Code von Belegt läuft nur in belegt-restore.service
  restore = pkgs.writeShellApplication {
    name = "belegt-restore";
    # aufraeumen ruft trap auf
    excludeShellChecks = [ "SC2329" ];
    runtimeInputs = [
      pkgs.coreutils
      config.systemd.package
    ];
    text = ''
      [ "$(id -u)" = 0 ] || { echo "Als root aufrufen." >&2; exit 1; }
      echo "Ersetzt Datenbank und Originale von Belegt durch den Stand in ${cfg.backup.directory}."
      read -r -p "Mit 'ja' bestätigen: " antwort
      [ "$antwort" = ja ] || { echo "Abgebrochen."; exit 1; }
      aufraeumen() {
        rm -f ${restoreFlag}
        # -h und -P: Verknüpfungen nie folgen
        chown -RhP ${app}:belegt ${documents}
        chmod -R u=rwX,g=rX,o= ${documents}
        systemctl start belegt-server.service belegt-worker.service
      }
      # Hält auch Server und Worker an; der Start danach vergibt die Rechte der App neu
      systemctl stop belegt-migrate.service belegt-backup.service
      trap aufraeumen EXIT
      chown -RhP ${owner}:belegt ${documents}
      touch ${restoreFlag}
      rc=0
      systemctl start belegt-restore.service || rc=$?
      journalctl --unit=belegt-restore.service --invocation=0 --output=cat --no-pager
      exit "$rc"
    '';
  };
in
{
  options.services.belegt = {
    enable = lib.mkEnableOption "Belegt, das Dokumentenarchiv mit GoBD-Modus";

    package = mkOption {
      type = types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "belegt.packages.\${system}.default";
      description = "Das Paket von Belegt.";
    };

    url = mkOption {
      type = types.str;
      example = "https://belegt.example.de";
      description = "Adresse, unter der Belegt im Browser erreichbar ist (`BETTER_AUTH_URL`).";
    };

    port = mkOption {
      type = types.port;
      default = 3000;
      description = "Port auf 127.0.0.1, für einen Reverse Proxy auf demselben Rechner.";
    };

    environmentFile = mkOption {
      type = types.externalPath;
      example = "/run/secrets/belegt.env";
      description = ''
        Datei mit den Geheimnissen, außerhalb des Nix-Stores: `BETTER_AUTH_SECRET` (`openssl rand -hex 32`) und
        `BELEGT_SCHLUESSEL` (`openssl rand -base64 32`), dazu die übrigen geheimen Einstellungen. Sie gehört an einen
        zweiten Ort: Ohne `BELEGT_SCHLUESSEL` lassen sich Postfach-Passwörter aus einer Sicherung nicht entschlüsseln.
      '';
    };

    settings = mkOption {
      type = types.attrsOf (
        types.oneOf [
          types.bool
          types.int
          types.str
        ]
      );
      default = { };
      example = {
        ARCHIVFASSUNG = false;
      };
      description = "Weitere Einstellungen als Umgebungsvariablen (docs/entwicklung.md). Steht lesbar im Nix-Store.";
    };

    ocrLanguages = mkOption {
      type = types.listOf types.str;
      default = [
        "deu"
        "eng"
      ];
      description = "Sprachen der Texterkennung (Tesseract).";
    };

    allowedAddresses = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "192.0.2.25" ];
      description = ''
        Adressen oder Netze (CIDR), zu denen Belegt Verbindungen aufbauen darf, etwa der IMAP-Server. Leer: gar keine;
        Postfächer, Webhooks, Benachrichtigungen per Mail, OIDC und S3 gehen dann nicht.

        Mit einem Eintrag laufen Server und Worker im Netz des Rechners und erreichen auch dessen Dienste auf localhost.
        Namen löst Belegt nur auf, wenn der DNS-Server hier (oder auf localhost) steht; über DNS können Daten abfließen.
        Sicherer sind feste Einträge in `networking.hosts`.
      '';
    };

    backup = {
      enable = lib.mkEnableOption ''
        `belegt-backup.service`. Der Dienst legt Datenbank und Originale in `backup.directory` ab. Er hat keinen
        Zeitplan; er ist Voraussetzung für den eigenen Backup-Dienst, etwa restic
      '';

      directory = mkOption {
        type = types.externalPath;
        default = "/var/backup/belegt";
        description = "Zielordner, nur für Belegt: der eine Ordner, den das Backup sichern muss.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = lib.versionAtLeast postgres.finalPackage.version "16";
            message = "services.belegt braucht PostgreSQL 16 oder neuer (services.postgresql.package).";
          }
        ];

        users.groups.belegt = { };
        users.users = lib.genAttrs [ owner app ] (_: {
          isSystemUser = true;
          group = "belegt";
        });

        services.postgresql = {
          enable = lib.mkDefault true;
          ensureDatabases = [ database ];
          ensureUsers = [
            {
              name = owner;
              ensureDBOwnership = true;
              # Einspielen legt die Datenbank neu an
              ensureClauses.createdb = true;
            }
            { name = app; }
          ];
          # Vor allen anderen Regeln: Beide Rollen kommen nur an die eigene Datenbank, nie an die anderer Dienste.
          # „postgres“ braucht der Eigentümer zum Einspielen (CREATE und DROP DATABASE).
          authentication = lib.mkOrder 600 ''
            local ${database},${database}_restore,postgres ${owner} peer map=belegt
            local ${database} ${app} peer map=belegt
            local all ${owner},${app} reject
            host  all ${owner},${app} all reject
          '';
          # Die Migration prüft auch die Anmeldung der App
          identMap = ''
            belegt ${owner} ${owner}
            belegt ${owner} ${app}
            belegt ${app} ${app}
          '';
        };

        systemd.services = {
          belegt-migrate = lib.mkMerge [
            afterDatabase
            {
              description = "Belegt: Migrationen und Rechte der App";
              environment = environment // {
                MIGRATION_DATABASE_URL = databaseUrl owner;
              };
              confinement = confinement [ cfg.package ];
              serviceConfig =
                sandbox owner
                // offline
                // {
                  Type = "oneshot";
                  RemainAfterExit = true;
                  ExecStart = "${bun} --no-install server/migrieren.ts";
                  WorkingDirectory = root;
                };
            }
          ];

          belegt-server = appService "Belegt: Server" "server/index.ts" {
            # Bereit, wenn der Port antwortet
            serviceConfig.ExecStartPost = "${lib.getExe pkgs.bash} -c 'until (exec 3<>/dev/tcp/127.0.0.1/${toString cfg.port}) 2>/dev/null; do ${pkgs.coreutils}/bin/sleep 0.2; done'";
          };

          belegt-worker = appService "Belegt: Worker" "server/worker.ts" { };
        };
      }

      # Der Server lauscht auf allen Adressen. Im leeren Netz-Namensraum ist das folgenlos; systemd nimmt Verbindungen
      # nur auf 127.0.0.1 an und reicht sie hinein.
      (lib.mkIf isolated {
        systemd.sockets.belegt-proxy = {
          description = "Belegt: Port auf 127.0.0.1";
          wantedBy = [ "sockets.target" ];
          listenStreams = [ "127.0.0.1:${toString cfg.port}" ];
        };
        systemd.services.belegt-proxy = {
          description = "Belegt: Verbindungen in den Netz-Namensraum des Servers";
          requires = [
            "belegt-server.service"
            "belegt-proxy.socket"
          ];
          after = [
            "belegt-server.service"
            "belegt-proxy.socket"
          ];
          unitConfig.JoinsNamespaceOf = "belegt-server.service";
          serviceConfig = {
            ExecStart = "${config.systemd.package}/lib/systemd/systemd-socket-proxyd 127.0.0.1:${toString cfg.port}";
            DynamicUser = true;
            PrivateNetwork = true;
            ProtectHome = true;
            CapabilityBoundingSet = "";
            RestrictAddressFamilies = [
              "AF_UNIX"
              "AF_INET"
            ];
          };
        };
      })

      (lib.mkIf cfg.backup.enable {
        systemd.tmpfiles.settings.belegt =
          lib.genAttrs
            [
              cfg.backup.directory
              "${cfg.backup.directory}/originale"
            ]
            (_: {
              d = {
                user = owner;
                group = "belegt";
                mode = "0700";
              };
            });

        systemd.services = {
          belegt-backup = lib.mkMerge [
            afterDatabase
            {
              description = "Belegt: Datenbank und Originale ablegen";
              environment =
                libpq
                // {
                  DOKUMENTE_DIR = documents;
                  BACKUP_PATHS = documents;
                }
                // lib.filterAttrs (name: _: name == "S3_ENDPUNKT") environment;
              confinement = confinement [ cfg.package ];
              serviceConfig =
                sandbox owner
                // offline
                // {
                  Type = "oneshot";
                  ExecStart = lib.getExe dump;
                  UMask = "0077";
                  BindReadOnlyPaths = [
                    "/run/postgresql"
                    documents
                  ];
                  BindPaths = [ cfg.backup.directory ];
                  ReadWritePaths = [ "+${cfg.backup.directory}" ];
                };
            }
          ];

          belegt-restore = lib.mkMerge [
            afterDatabase
            {
              description = "Belegt: Stand prüfen und einspielen (nur über den Befehl belegt-restore)";
              unitConfig.AssertPathExists = restoreFlag;
              environment =
                environment
                // libpq
                // {
                  DOKUMENTE_DIR = documents;
                  BELEGT_APP = root;
                };
              path = [
                postgres.finalPackage
                cfg.package.passthru.bun
                pkgs.diffutils
              ];
              confinement = confinement [
                cfg.package
                cfg.package.passthru.bun
                postgres.finalPackage
                pkgs.coreutils
                pkgs.diffutils
                pkgs.findutils
              ];
              serviceConfig = lib.mkMerge [
                (sandbox owner)
                network
                {
                  Type = "oneshot";
                  # Der Eigentümer der Dateien steht danach fest; das setzt der Befehl belegt-restore
                  ExecStart = "${lib.getExe pkgs.bash} ${root}/deploy/backup/einspielen ${cfg.backup.directory}/stand ${cfg.backup.directory}";
                  EnvironmentFile = cfg.environmentFile;
                  BindReadOnlyPaths = [ cfg.backup.directory ];
                  BindPaths = [ documents ];
                  ReadWritePaths = [ "+${documents}" ];
                }
              ];
            }
          ];
        };

        environment.systemPackages = [ restore ];
      })
    ]
  );
}
