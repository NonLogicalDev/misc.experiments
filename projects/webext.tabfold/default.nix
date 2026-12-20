{
  lib,
  stdenvNoCC,
  bun,
  coreutils,
  diffutils,
  writeShellApplication,
  runCommand,
  exact,
  writableTmpDirAsHomeHook,
}: let
  source = files:
    lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.unions files;
    };
  manifests = [./package.json ./bun.lock];

  # Fetch the lockfile once for both supported Linux architectures. The
  # compiler and tests run in a separate derivation without network access.
  bunDeps = stdenvNoCC.mkDerivation {
    name = "tabfold-bun-deps";
    src = source manifests;
    nativeBuildInputs = [bun writableTmpDirAsHomeHook];
    impureEnvVars = lib.fetchers.proxyImpureEnvVars;
    dontConfigure = true;
    dontFixup = true;
    buildPhase = ''
      export BUN_INSTALL_CACHE_DIR="$out"
      bun pm fetch --os=linux --cpu='*' --libc=glibc
      # Bun's version aliases contain absolute paths. Frozen installs
      # read the versioned directories directly.
      find "$out" -mindepth 2 -maxdepth 3 -type l -delete
      find "$out" -mindepth 1 -maxdepth 2 -type d -empty -delete
    '';
    dontInstall = true;
    outputHashMode = "recursive";
    outputHash = "sha256-MLO8oSx8kLYblsDN50POtB01/eJ5hLPsicvzWec3DGc=";
  };
in
  stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "tabfold";
    version = (lib.importJSON ./package.json).version;
    src = source (manifests ++ [./tsconfig.json ./src ./assets]);
    nativeBuildInputs = [bun exact writableTmpDirAsHomeHook];
    strictDeps = true;
    configurePhase = ''
      runHook preConfigure
      export BUN_INSTALL_CACHE_DIR=${bunDeps}
      bun install --offline --frozen-lockfile --ignore-scripts --backend=copyfile
      # The upstream launchers expect /usr/bin/env, absent in the sandbox.
      substituteInPlace node_modules/{typescript/bin/tsc,vite/bin/vite.js} \
        --replace-fail "#!/usr/bin/env node" "#!${lib.getExe bun}"
      runHook postConfigure
    '';
    buildPhase = ''
      runHook preBuild
      bun run build
      runHook postBuild
    '';
    doCheck = true;
    checkPhase = ''
      runHook preCheck
      bun test src/tests/core.test.ts src/tests/reorder.test.ts
      runHook postCheck
    '';
    installPhase = ''
      runHook preInstall
      cp -R dist "$out"
      runHook postInstall
    '';
    dontFixup = true;
    allowedReferences = [];
    passthru = {
      inherit bunDeps;
      install = writeShellApplication {
        name = "tabfold-install";
        runtimeInputs = [bun coreutils diffutils];
        meta.description = "Install the checked Tabfold package into dist/";
        text = ''
          exec bun ${./src/build/install.ts} ${finalAttrs.finalPackage} "$@"
        '';
      };
      tests.install =
        runCommand "tabfold-install-test" {
          nativeBuildInputs = [finalAttrs.passthru.install];
        } ''
          mkdir src
          cp ${./package.json} package.json
          cp ${./src/manifest.json} src/manifest.json
          tabfold-install
          diff -qr ${finalAttrs.finalPackage} dist
          touch dist/chrome/stale.js
          tabfold-install
          diff -qr ${finalAttrs.finalPackage} dist
          touch dist/unrelated
          if tabfold-install 2>error; then exit 1; fi
          grep -q 'Refusing to replace unexpected output: dist/unrelated' error
          test -e dist/unrelated
          mv dist saved
          ln -s saved dist
          if tabfold-install 2>error; then exit 1; fi
          grep -q 'Expected dist to be a real directory' error
          test -L dist
          test -e saved/unrelated
          touch "$out"
        '';
    };
    meta.description = "Tabfold extensions for Chrome and Firefox";
  })
