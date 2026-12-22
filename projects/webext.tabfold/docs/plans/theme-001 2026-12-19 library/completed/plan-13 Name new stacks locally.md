# Name new stacks locally

## Goal

Give each newly captured unnamed stack a memorable random name that survives reloads, search and backup.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Use random names inspired by Ubuntu and Docker. Keep all data local and retain the existing TypeScript, Exact and Nix build.
- A01 | assumption | agent | chat-be12f919c0e0 | Use short alliterative English adjective and animal pairs in title case, such as Quiet Quail. Choose independently of tab content. Do not add network access, preferences or dependencies.
- A02 | assumption | agent | chat-be12f919c0e0 | Apply names once during capture to ordinary saves, single tabs, copies and untitled native groups. Keep explicit browser names. Leave imports, existing stacks and deliberate blank renames untouched. Supersede plan 11 A06 only for new unnamed native captures. Restoring uses the saved name.
- A03 | assumption | agent | chat-be12f919c0e0 | Avoid case-insensitive duplicates with existing names and names in the same capture. Use a numeric suffix after exhausting the available pairs. Reuse the existing group name field so search, rename and JSON export work normally.
- A04 | assumption | agent | chat-be12f919c0e0 | Verify in disposable Chromium and Firefox profiles, update the existing dist folder and keep the checkpoint local.

## Work

- [x] Assign names inside the save transaction and verify collisions, native groups and preservation.
- [x] Check reload, rename and search in both browsers, rebuild and verify the installed packages.

Verified 684 distinct pairs before numbering and 2,000 unique results in one batch. All 39 tests, the repeat Nix build, flake checks, Chromium and Firefox suites, installed directory comparisons and both ZIP checksums passed. Reload the existing Chrome extension to use this build.
