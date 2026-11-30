{ pkgs }:

pkgs.buildGoModule {
  pname = "degen-crypto";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./go.mod ./go.sum ./cmd ./internal ./LICENSES ];
  };
  vendorHash = "sha256-fRpzoYhZ63WDXW4QS+Y5dpM1mamN0YmXerV10qDPctY=";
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
