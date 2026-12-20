# Model library state in Exact

## Goal

Use typed records, variants and component state for Tabfold's filters and dialogs. Order related identifiers from general to specific. Keep the layout, single contract, command types and local storage behavior.

## Work

- [x] Check the pinned web compiler's support for local drafts, actions and dialog events.
- [x] Separate applied dates, temporary edits, group actions, removal details and settings errors.
- [x] Verify cancel, reopen and failure behavior, then run the Nix checks and both browser suites before installing.

## Results

The [library contract](../../../../src/ui/app.contract) now keeps six mutable fields in App. The date panel, rename dialog and import dialog own their drafts. Settings handles its own mutation results. The compiler rejects dots in action names, so Exact and [TypeScript](../../../../src/ui/app.ts) share domain-first camelCase names.

The Nix build and rebuild passed 22 core tests each. The installer checks and Alejandra passed on x86_64 Linux. Chromium and Firefox verified cancellation, reopening, confirmation details and isolation of settings errors using disposable profiles. The installed files matched the store output and both [archive checksums](../../../SHA256SUMS) verified.

The desktop, narrow and settings captures matched the prior build exactly. The date panel capture differed by at most three intensity levels per channel. Exact still reports that ordered input replay before activation is unavailable for indirectly bound controls.
