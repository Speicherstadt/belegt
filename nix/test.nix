# Belegt in einer VM neben einem Postgres, das schon einem anderen Dienst gehört. Zwei unabhängige Prüfungen, die
# nebeneinander laufen: „sandbox“ greift aus den Diensten heraus an, „backup“ legt ab und spielt wieder ein.
self: part:
{ lib, pkgs, ... }:
{
  name = "belegt-${part}";

  nodes.machine =
    { config, ... }:
    {
      imports = [ self.nixosModules.default ];
      virtualisation.memorySize = 3072;
      virtualisation.cores = 2;

      services.postgresql = {
        enable = true;
        ensureDatabases = [ "andere" ];
        ensureUsers = [
          {
            name = "andere";
            ensureDBOwnership = true;
          }
        ];
      };

      services.belegt = {
        enable = true;
        url = "http://localhost:3000";
        # Nur für den Test im Store
        environmentFile = "/etc/belegt.env";
        backup.enable = true;
      };
      environment.etc."belegt.env".text = ''
        BETTER_AUTH_SECRET=${lib.concatStrings (lib.genList (_: "0123abcd") 8)}
        BELEGT_SCHLUESSEL=MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=
      '';

      # Dienst auf localhost und im Netz, den Belegt nicht erreichen darf
      systemd.services.nachbar = {
        wantedBy = [ "multi-user.target" ];
        serviceConfig.ExecStart = "${lib.getExe pkgs.python3} -m http.server 8099";
      };

      # Wie der Backup-Dienst der eigenen Infrastruktur
      systemd.services.restic-ersatz = {
        requires = [ "belegt-backup.service" ];
        after = [ "belegt-backup.service" ];
        serviceConfig.Type = "oneshot";
        script = "cp -r ${config.services.belegt.backup.directory} /root/kopie";
      };

      # Ein Scan für die Texterkennung
      environment.etc."scan.png".source =
        pkgs.runCommand "scan.png" { nativeBuildInputs = [ pkgs.imagemagick ]; }
          "magick -size 1200x300 xc:white -font ${pkgs.dejavu_fonts}/share/fonts/truetype/DejaVuSans.ttf -pointsize 64 -fill black -annotate +60+160 'Rechnung 4711' $out";

      # Mit Freigabe: nur die genannte Adresse
      specialisation.freigabe.configuration.services.belegt.allowedAddresses = [ "192.0.2.1" ];

      environment.systemPackages = [
        pkgs.jq
        pkgs.util-linux
      ];
    };

  testScript = ''
    import json
    import shlex

    machine.wait_for_unit("multi-user.target")
    machine.wait_for_unit("belegt-server.service")
    machine.wait_for_unit("belegt-worker.service")
    machine.wait_for_open_port(3000, "127.0.0.1")
    machine.succeed("curl -fsS http://127.0.0.1:3000/healthz")
    machine.succeed("curl -fsS http://127.0.0.1:3000/archiv | grep -q '<html'")

    def sql(query, db="belegt"):
        return machine.succeed(f"runuser -u postgres -- psql -XAt -v ON_ERROR_STOP=1 -d {db} -c \"{query}\"").strip()

    def set_up():
        """Richtet Belegt mit dem Code aus dem Log ein und meldet an"""
        code = machine.succeed("journalctl -u belegt-server -o cat | grep -oP 'Einrichtungscode: \\K.*' | tail -1").strip()
        account = shlex.quote(json.dumps({"name": "Test", "email": "test@example.de", "password": "ein-langes-Passwort-42"}))
        header = machine.succeed("grep -rhoP 'SETUP_CODE_HEADER = \"\\K[^\"]+' $(systemctl show -P WorkingDirectory belegt-server)/server/access/invitations.ts").strip()
        machine.succeed(
            "curl -fsS -c /root/cookies -H 'Origin: http://localhost:3000' -H 'Content-Type: application/json' "
            f"-H '{header}: {code}' -d {account} http://localhost:3000/api/auth/sign-up/email"
        )

    def upload(path):
        return machine.succeed(
            "curl -fsS -b /root/cookies -H 'Origin: http://localhost:3000' "
            f"-F datei=@{path} http://localhost:3000/api/dokumente"
        )
  ''
  + builtins.readFile ./test-${part}.py;
}
