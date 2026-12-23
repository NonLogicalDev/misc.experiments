# Tighten the list indent

## Goal

Move tab listings closer to the left edge of each group in the library and sidebar.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Reduce the listing’s left indent. Preserve compact rows and the shared group heading. Keep domains under titles in narrow views.
- A01 | assumption | agent | chat-be12f919c0e0 | Reduce the space inside each group. Keep the centered 1200 px limit, column order, icon sizes and row heights. Align desktop group names and tab titles 64 px from the heading edge. Keep the 24 px grip and leave 3 px between the sidebar color stripe and favicon.
- A02 | assumption | agent | chat-be12f919c0e0 | Check the layout in temporary browser profiles, refresh affected previews and the installed build, and keep this change local.

## Work

- [x] Adjust desktop and narrow spacing and check the title offsets.
- [x] Verify browser behavior, screenshots and the installed files.

Desktop titles moved left by 38 px on wide screens and 18 px at intermediate widths. Sidebar titles moved left by 1–5 px. The [Chromium checks](../../../../src/tests/chromium.ts) verified the offsets and drag behavior. Both browser suites, 39 tests, flake checks and the repeat build passed. The installed directories and ZIPs matched the Nix output.
