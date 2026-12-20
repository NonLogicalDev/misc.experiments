{
  writeShellApplication,
  bun,
  coreutils,
  exact,
}:
# Write to the checkout so reloading the unpacked extension keeps its ID and storage.
writeShellApplication {
  name = "tabfold-build";
  meta.description = "Compile and test Tabfold for Chrome and Firefox";
  runtimeInputs = [bun coreutils exact];
  text = ''
    test -f src/ui/app.contract || { echo "Run from projects/webext.tabfold" >&2; exit 1; }
    bun install --frozen-lockfile --ignore-scripts
    bun run build
    bun test src/tests/core.test.ts
    if [[ "''${1:-}" == "--browsers" ]]; then
      bun run test:chromium
      bun run test:firefox
    fi
    sha256sum "''${OUT_DIR:-dist}"/tabfold-*.zip
  '';
}
