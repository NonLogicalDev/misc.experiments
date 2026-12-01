{ pkgs }:

pkgs.buildGoModule {
  pname = "degen-crypto";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./go.mod ./go.sum ./cmd ./internal ./LICENSES ];
  };
  vendorHash = "sha256-5r0aSHa0n3P0sAyKy4GBI0CNCplv3p9lnsJw6bvx2nk=";
  subPackages = [ "cmd/degen-crypto" ];
  checkPhase = ''
    runHook preCheck
    go test ./...
    runHook postCheck
  '';
  postInstall = ''
    mkdir -p "$out/share/licenses/degen-crypto"
    cp LICENSES/PyCryptodome.txt "$out/share/licenses/degen-crypto/"
  '';
  meta.description = "Deterministic key, certificate, and password derivation tools";
}
