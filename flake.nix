{
  description = "Belegt – selbst gehostetes Dokumentenarchiv mit GoBD-Modus";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      eachSystem = systems: f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      linux = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      withDarwin = linux ++ [ "aarch64-darwin" ];
    in
    {
      packages = eachSystem linux (pkgs: rec {
        belegt = pkgs.callPackage ./nix/package.nix { };
        default = belegt;
      });

      devShells = eachSystem withDarwin (pkgs: {
        default = pkgs.callPackage ./nix/shell.nix { };
        # Dazu Chromium für Playwright; eigene Shell, weil es groß ist
        e2e = pkgs.callPackage ./nix/shell.nix { withBrowser = true; };
      });

      nixosModules = rec {
        belegt = import ./nix/module.nix self;
        default = belegt;
      };

      checks = eachSystem linux (pkgs: {
        package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        nixos-sandbox = pkgs.testers.runNixOSTest (import ./nix/test.nix self "sandbox");
        nixos-backup = pkgs.testers.runNixOSTest (import ./nix/test.nix self "backup");
      });

      formatter = eachSystem withDarwin (pkgs: pkgs.nixfmt-tree);
    };
}
