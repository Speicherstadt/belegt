# Belegt wie im Containerfile: gebaute Oberfläche, Server und Laufzeitabhängigkeiten unter share/belegt. Die Programme
# startet nix/module.nix mit bun aus diesem Ordner, denn der Server sucht die Oberfläche in ./dist.
{
  lib,
  stdenv,
  callPackage,
  bun,
}:
let
  root = ../.;
  nodeModules = callPackage ./node-modules.nix { };
  lockFile = root + "/bun.lock";
  buildModules = nodeModules { inherit lockFile; };
  runtimeModules = nodeModules {
    inherit lockFile;
    production = true;
  };
in
stdenv.mkDerivation {
  pname = "belegt";
  inherit (lib.importJSON (root + "/package.json")) version;

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions (
      map (path: root + "/${path}") [
        "deploy/backup"
        "drizzle"
        "index.html"
        "messages"
        "package.json"
        "project.inlang"
        "public"
        "server"
        "shared"
        "src"
        "tsconfig.json"
        "vite.config.ts"
      ]
    );
  };

  nativeBuildInputs = [ bun ];

  # Rolldown, Tailwind und Lightning CSS sind fertige Bibliotheken von npm und suchen libstdc++ und libgcc_s
  env.LD_LIBRARY_PATH = lib.makeLibraryPath [ stdenv.cc.cc.lib ];

  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    # Kopie statt Verweis: Vite und Paraglide schreiben neben die Pakete
    cp -r --no-preserve=ownership ${buildModules}/node_modules node_modules
    chmod -R u+w node_modules
    bun node_modules/@inlang/paraglide-js/bin/run.js compile \
      --project ./project.inlang --outdir ./src/paraglide --strategy preferredLanguage baseLocale
    bun --bun node_modules/vite/bin/vite.js build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/share/belegt/deploy
    cp -r dist drizzle server shared package.json $out/share/belegt/
    cp -r deploy/backup $out/share/belegt/deploy/
    find $out/share/belegt -name '*.test.ts' -delete
    ln -s ${runtimeModules}/node_modules $out/share/belegt/node_modules
    runHook postInstall
  '';

  # Nichts zu strippen oder zu patchen: TypeScript, WebAssembly und Bash
  dontFixup = true;

  passthru = { inherit bun buildModules runtimeModules; };

  meta = {
    description = "Selbst gehostetes Dokumentenarchiv mit GoBD-Modus";
    homepage = "https://belegt.store/";
    license = lib.licenses.agpl3Only;
    platforms = lib.platforms.linux;
  };
}
