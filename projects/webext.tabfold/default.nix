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
  installer = package: name: layout: description:
    writeShellApplication {
      inherit name;
      runtimeInputs = [bun coreutils diffutils];
      meta.description = description;
      text = ''
        exec bun ${./src/build/install.ts} ${package} ${layout} "$@"
      '';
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
      install = installer finalAttrs.finalPackage "tabfold-install" "full" "Install both checked Tabfold packages";
      run-webext-build = installer finalAttrs.finalPackage "run-webext-build" "chrome" "Build Tabfold and copy the unpacked Chrome extension";
      tests.install =
        runCommand "tabfold-install-test" {
          nativeBuildInputs = [finalAttrs.passthru.install finalAttrs.passthru.run-webext-build];
        } ''
          package=${finalAttrs.finalPackage}
          reject() {
            if run-webext-build "$@" 2>error; then exit 1; fi
          }
          (
            mkdir fresh
            cd fresh
            run-webext-build ./dist > log
            grep -Fx "Chrome: $PWD/dist" log
            grep -Fx "Firefox: $package/tabfold-firefox.zip" log
            test -w dist/manifest.json
            touch dist/stale.js
            run-webext-build ./dist/
            run-webext-build
            diff -qr "$package/chrome" dist
            mkdir empty
            run-webext-build empty
            diff -qr "$package/chrome" empty
            run-webext-build "$PWD/custom path/unpacked"
            diff -qr "$package/chrome" 'custom path/unpacked'
            ln -s dist link
            mkdir unrelated
            touch unrelated/.keep
            for path in link/ unrelated dist/manifest.json . .. / "" --unknown; do
              reject "$path"
            done
            reject dist extra
            test -L link && test -f unrelated/.keep
            diff -qr "$package/chrome" dist
            test -z "$(find . -name '.tabfold-install-*' -print -quit)"
          )
          tabfold-install
          diff -qr ${finalAttrs.finalPackage} dist
          touch dist/chrome/stale.js
          tabfold-install
          diff -qr ${finalAttrs.finalPackage} dist
          touch dist/unrelated
          if tabfold-install 2>error; then exit 1; fi
          grep -q 'Refusing to replace unexpected output: .*/dist/unrelated' error
          test -e dist/unrelated
          mv dist saved
          ln -s saved dist
          if tabfold-install 2>error; then exit 1; fi
          grep -q 'Expected a real directory' error
          test -L dist
          test -e saved/unrelated
          mkdir upgrade
          cd upgrade
          tabfold-install
          run-webext-build ./dist
          for app in run-webext-build tabfold-install; do
            touch dist/stale.js dist/chrome/stale.js
            "$app"
            diff -qr "$package/chrome" dist/chrome
            diff -qr "$package/firefox" dist/firefox
            cmp "$package/tabfold-firefox.zip" dist/tabfold-firefox.zip
            diff -qr -x chrome -x firefox -x '*.zip' "$package/chrome" dist
          done
          touch "$out"
        '';
    };
    meta.description = "Tabfold extensions for Chrome and Firefox";
  })
