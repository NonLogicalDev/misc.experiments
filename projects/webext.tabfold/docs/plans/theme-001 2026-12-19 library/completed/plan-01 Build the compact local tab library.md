# Build the compact local tab library

## Goal

Save and restore tabs in the current browser profile. Keep the library compact and searchable across Chrome and Firefox. Keep saved addresses and icons local.

## Build layout

Use flake-parts for the development shell and app. Keep packaging in default.nix. Use Bun for dependency installation, type checking and tests. Package the pinned Exact CLI and its WebAssembly target in Nix so a fresh checkout needs no local compiler. Run Exact and Vite from the project directory so the unpacked Chrome installation keeps the same path. Store icons under assets/icons in the project and in both packages.

## Work

- [x] Reproduce the search failure. Searching for one page showed every tab in its group.
- [x] Compile Exact views with Vite and type-check all TypeScript, including build code and browser tests.
- [x] Verify search, jumping, inclusive dates, folding, Starred, removal and the settings switches in disposable browser profiles.
- [x] Compare desktop and narrow layouts with the approved design. Check icons, domain alignment and access to removal.
- [x] Check both packages, local data handling and the absence of HTTP requests from monitored extension contexts. Rebuild and verify checksums.

## Verification

Use the [build and test instructions](../../../../README.md#rebuild-and-verify). Use synthetic tabs for all browser tests. Keep the existing Chrome installation path and local storage intact.

## Results

- The Nix build compiled Expo Exact from source on x86_64 Linux, installed dependencies from the Bun lockfile and produced both archives with matching [checksums](../../../SHA256SUMS) on a second run.
- All 14 core tests passed. Disposable Chromium and Firefox profiles passed the [browser checks](../../../../src/tests/). Chromium verified keyboard focus after a cancellation and after a removal.
- The [layout review](../../../design-qa.md) covers the desktop and narrow previews. A generic favicon remains the fallback when no local icon is available.
- Existing Chrome registrations use the same output directory. The personal browser was not reloaded during testing. Firefox testing used a temporary installation.
