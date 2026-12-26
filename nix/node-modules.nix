# node_modules aus bun.lock, ohne „bun install“: Die Schlüssel unter „packages“ nennen den Ort jedes Pakets
# („a/b“ ist node_modules/a/node_modules/b), und jeder Eintrag trägt seine Prüfsumme. So braucht Nix keinen eigenen
# Hash, der bei jedem Update einer Abhängigkeit nachgezogen werden müsste.
{
  lib,
  stdenvNoCC,
  fetchurl,
  runCommand,
}:
{
  lockFile,
  # Nur, was „dependencies“ zur Laufzeit braucht
  production ? false,
}:
let
  # bun.lock ist JSON mit Kommas vor schließenden Klammern
  lock = builtins.fromJSON (
    lib.concatMapStrings (part: if lib.isList part then lib.head part else part) (
      builtins.split ",[[:space:]]*([]}])" (builtins.readFile lockFile)
    )
  );

  # [ id registry info integrity ] aus npm, [ id info integrity ] von einer Adresse. Pakete aus GitHub
  # (@firsttris/checks, nur für den Lint) braucht der Bau nicht.
  parse =
    key: entry:
    let
      id = builtins.match "(@?[^@]+)@(.*)" (lib.head entry);
      name = lib.elemAt id 0;
      source = lib.elemAt id 1;
      fromNpm = lib.isString (lib.elemAt entry 1);
      registry = lib.elemAt entry 1;
    in
    {
      inherit key;
      info = lib.findFirst lib.isAttrs { } entry;
      github = lib.hasPrefix "github:" source;
      src = fetchurl {
        name = lib.strings.sanitizeDerivationName "${baseNameOf name}.tgz";
        url =
          if !fromNpm then
            source
          else if registry != "" then
            registry
          else
            "https://registry.npmjs.org/${name}/-/${baseNameOf name}-${source}.tgz";
        hash = lib.last entry;
      };
    };

  platform = stdenvNoCC.hostPlatform;
  fits =
    info:
    let
      allows = field: value: !(info ? ${field}) || lib.elem value (lib.toList info.${field});
    in
    allows "os" platform.node.platform && allows "cpu" platform.node.arch && allows "libc" "glibc";

  packages = lib.filterAttrs (_: p: !p.github && fits p.info && !(p.info.bundled or false)) (
    lib.mapAttrs parse lock.packages
  );

  # „@a/b/c“ -> [ "@a/b" "c" ]
  segments = key: map lib.head (lib.filter lib.isList (builtins.split "(@[^/]+/[^/]+|[^/]+)" key));

  # Wie Node: erst neben den eigenen Abhängigkeiten suchen, dann eine Ebene höher
  resolve =
    path: name:
    let
      key = lib.concatStringsSep "/" (path ++ [ name ]);
    in
    if packages ? ${key} then
      [ { inherit key; } ]
    else if path == [ ] then
      [ ]
    else
      resolve (lib.init path) name;

  dependenciesOf =
    { key, ... }:
    let
      inherit (packages.${key}) info;
      names = lib.attrNames (
        (info.dependencies or { })
        // (info.optionalDependencies or { })
        // removeAttrs (info.peerDependencies or { }) (info.optionalPeers or [ ])
      );
    in
    lib.concatMap (resolve (segments key)) names;

  selected =
    if production then
      map ({ key }: packages.${key}) (
        lib.genericClosure {
          startSet = lib.concatMap (resolve [ ]) (lib.attrNames lock.workspaces."".dependencies);
          operator = dependenciesOf;
        }
      )
    else
      lib.attrValues packages;
in
assert lib.assertMsg (
  lock.lockfileVersion == 2
) "nix/node-modules.nix kennt nur bun.lock in Version 2";
runCommand "belegt-node-modules${lib.optionalString production "-production"}" { } (
  lib.concatMapStrings (
    p:
    let
      directory = "$out/node_modules/${lib.concatStringsSep "/node_modules/" (segments p.key)}";
    in
    ''
      mkdir -p ${directory}
      tar -xzf ${p.src} -C ${directory} --strip-components=1 --no-same-owner --warning=no-unknown-keyword
    ''
  ) selected
  # Manche Pakete tragen Dateien ohne Leserecht oder Ordner ohne Ausführrecht
  + ''
    chmod -R u+rwX,go+rX $out
    # Beispieldaten (fast 50 MB), wie im Containerfile
    rm -rf $out/node_modules/pst-extractor/example
  ''
)
