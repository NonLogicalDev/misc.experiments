{
  exactSrc,
  rust-bin,
  makeRustPlatform,
}: let
  toolchain = (builtins.fromTOML (builtins.readFile (exactSrc + "/rust-toolchain.toml"))).toolchain;
  rust = rust-bin.stable.${toolchain.channel}.minimal.override {inherit (toolchain) targets;};
  platform = makeRustPlatform {
    cargo = rust;
    rustc = rust;
  };
in
  platform.buildRustPackage {
    pname = "expo-exact";
    version = "0.1.0-${exactSrc.shortRev}";
    src = exactSrc;
    cargoLock = {
      lockFile = exactSrc + "/Cargo.lock";
      outputHashes."ibex-aot-0.1.0" = "sha256-fEaRyZZ0whSVIx4DIbmg+oEsmRy464zWcFiLw/j5osA=";
    };
    buildType = "debug";
    cargoBuildFlags = ["-p" "exact-cli" "--bin" "exact"];
    doCheck = false;
    meta.mainProgram = "exact";
  }
