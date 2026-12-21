{
  description = "Build and check Tabfold for Chrome and Firefox";
  inputs = {
    nixpkgs.url = "https://flakehub.com/f/DeterminateSystems/nixpkgs-weekly/0.1";
    rust-overlay.url = "github:oxalica/rust-overlay";
    rust-overlay.inputs.nixpkgs.follows = "nixpkgs";
    exact = {
      url = "github:expo/exact/59013f502b3835ce0001032e059e48910c447a5d";
      flake = false;
    };
    flake-parts.url = "github:hercules-ci/flake-parts";
    flake-parts.inputs.nixpkgs-lib.follows = "nixpkgs";
  };

  outputs = inputs @ {flake-parts, ...}:
    flake-parts.lib.mkFlake {inherit inputs;} {
      systems = ["x86_64-linux" "aarch64-linux"];
      perSystem = {pkgs, ...}: let
        exact = pkgs.callPackage ./src/build/exact.nix {
          exactSrc = inputs.exact;
          rust-bin = inputs.rust-overlay.lib.mkRustBin {} pkgs;
        };
        tabfold = pkgs.callPackage ./default.nix {inherit exact;};
        app = executable: {
          type = "app";
          program = pkgs.lib.getExe executable;
          inherit (executable) meta;
        };
      in {
        packages.default = tabfold;
        apps.default = app tabfold.install;
        apps.run-webext-build = app tabfold.run-webext-build;
        apps.install = app tabfold.install;
        checks.install = tabfold.tests.install;
        packages.exact = exact;
        formatter = pkgs.alejandra;
        devShells.default = pkgs.mkShellNoCC {
          packages = [pkgs.bun exact];
          BUN_INSTALL_CACHE_DIR = tabfold.bunDeps;
        };
      };
    };
}
