# Tabfold decisions

- Keep extension entry points in [src](../../../src/). Put [Exact views and UI logic](../../../src/ui/), [shared TypeScript](../../../src/lib/), [build helpers](../../../src/build/) and [tests](../../../src/tests/) in separate subdirectories.
- [Local storage and restore](../../../src/lib/core.ts) keep the saved copy until the browser accepts a restore. Save a new group before closing tabs. Never fetch favicons from a remote service.
- [Search](../../../src/lib/search.ts) matches terms within a single tab and its group name. Restrict bulk actions to visible results so a search cannot restore unrelated pages.
- [Calendar sections](../../../src/lib/dates.ts) use local time, Monday as the start of the week and inclusive date bounds.
- [The Nix runner](../../../default.nix) runs Bun, Exact and Vite from the checkout to preserve the unpacked extension path. [The flake](../../../flake.nix) exposes the runner, development shell and Alejandra. [The Exact package](../../../src/build/exact.nix) builds the CLI with the upstream Rust version and WebAssembly target. Static files live in [assets](../../../assets/).
