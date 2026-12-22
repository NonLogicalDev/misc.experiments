# Respect browser tab groups

## Goal

Provide an optional setting in the Exact library and sidebar that preserves native group boundaries on save and recreates them on group restore. Verify the complete workflow in Chrome and Firefox.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Add an option to respect browser tab groups. Retain local data control, TypeScript, Exact, both browsers, the existing Nix build and SSH-only upstream.
- A01 | assumption | agent | chat-be12f919c0e0 | Default to off to preserve existing behavior. Use the optional tabGroups permission as the switch state. Request access in the setting’s gesture, relinquish it when disabled or erased and refresh both views when it changes. Verify this in both browsers.
- C01 | condition | external | chat-be12f919c0e0 | [Chrome](https://developer.chrome.com/docs/extensions/reference/api/tabGroups) and [Firefox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabGroups) expose session-specific IDs. Store group metadata only and create a fresh native group from newly opened tab IDs. [Permission requests](https://developer.chrome.com/docs/extensions/reference/api/permissions) require a user gesture.
- A02 | assumption | agent | chat-be12f919c0e0 | Each native group becomes a separate saved group. Collect ungrouped tabs together, preserving tab order and first group appearance. Keep capture eligibility and selection rules, without expanding a selection. Save title, color and browser collapse state independently of the library fold state. Use the current saved name after renaming.
- A03 | assumption | agent | chat-be12f919c0e0 | Group commands recreate saved native groups when enabled, including filtered results. A single title opens independently. Ordinary saved groups stay ordinary. Moving a tab adopts its destination group. Preserve metadata in JSON with validation. Plain text can retain only group boundaries.
- A04 | assumption | agent | chat-be12f919c0e0 | If metadata cannot be read, leave the window untouched. Commit all saved groups together before closing tabs and recheck membership. On grouping failure keep saved entries even if removal after restore is enabled. Do not reuse an existing or shared native group.
- A05 | assumption | agent | chat-be12f919c0e0 | Use the repository installer and disposable profiles. Update generated screenshots that change and verify checksums. Keep changes local to this checkout.
- A06 | assumption | agent | chat-be12f919c0e0 | Show the original color on the group heading and use Untitled group for display only when the native name is empty. Keep an empty native title on restore.
- C02 | condition | external | chat-be12f919c0e0 | Chromium presents a browser permission prompt. The suite uses a private Xvfb display and xdotool for that prompt. Both test profiles activate the library before switching permission.

## Work

- [x] Implement opt-in permissions, typed state, save, restore and JSON import.
- [x] Verify selection, grouping failures and ordinary behavior in 36 tests. Confirm optional access, save, native restore and revocation in disposable Chromium and Firefox profiles.
- [x] Verify Alejandra, Nix rebuild, flake checks and installation. Compare the installed directories and archives to the build, verify checksums and update the settings preview. Reload the unpacked extension in Chrome to activate the change.
