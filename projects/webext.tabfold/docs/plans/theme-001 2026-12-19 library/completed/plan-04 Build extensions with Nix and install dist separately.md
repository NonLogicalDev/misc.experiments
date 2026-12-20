# Build extensions with Nix and install dist separately

## Goal

Make the default flake package the two unpacked extensions and their ZIPs. Keep compilation and tests isolated from the checkout. Use a separate installer to update Chrome's existing path.

## Work

- [x] Pin the Bun dependencies and build with Bun, Vite and Exact in a Nix sandbox.
- [x] Verify that building leaves the checkout's dist and node_modules untouched.
- [x] Install the checked output at the existing paths. Verify fresh and repeat installations, both browser suites and ZIP checksums.

## Results

The [package](../../../../default.nix) passed 20 Bun checks and a Nix rebuild on x86_64 Linux. Building left the checkout’s dist and node_modules unchanged. The unpacked extension files matched the previous release. Sorting ZIP entries made the archive order independent of filesystem traversal and changed both [checksums](../../../SHA256SUMS).

The [installer](../../../../src/build/install.ts) passed the flake checks for fresh and repeat installation, stale file removal and refusal to overwrite unrelated output or follow a symlink. Chromium and Firefox passed against the store package before installation. The installed tree and both ZIP files matched the package byte for byte.
