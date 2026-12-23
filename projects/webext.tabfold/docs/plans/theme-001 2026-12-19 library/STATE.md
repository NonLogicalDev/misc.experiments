# Tabfold library

[Plan 01 — Build the compact local tab library](completed/plan-01%20Build%20the%20compact%20local%20tab%20library.md) is complete. The TypeScript checks, Nix build, 14 core tests, Chromium and Firefox tests, visual review and ZIP checksums passed. Existing Chrome installations need a reload to pick up the new build.

[Plan 02 — Add fuzzy and structured search](completed/plan-02%20Add%20fuzzy%20and%20structured%20search.md) is complete. Both browser suites, all 18 core tests and repeat builds passed.

[Plan 03 — Run the interactive Exact UI locally](completed/plan-03%20Run%20the%20interactive%20Exact%20UI%20locally.md) is complete. The two isolated builds matched the files in dist. All 20 tests and both browser suites passed. Reload Tabfold in Chrome to activate the new runtime.

[Plan 04 — Build extensions with Nix and install dist separately](completed/plan-04%20Build%20extensions%20with%20Nix%20and%20install%20dist%20separately.md) is complete. The default Nix package now contains both extensions and ZIPs. The installer updated dist after both browser suites passed. The installed copies match the store output.

[Plan 05 — Type library commands and split Exact components](completed/plan-05%20Type%20library%20commands%20and%20split%20Exact%20components.md) is complete. The build now checks handlers against generated Exact declarations. All 22 tests, both browser suites and the repeat build passed. The installer updated dist.

[Plan 06 — Model library state in Exact](completed/plan-06%20Model%20library%20state%20in%20Exact.md) is complete. Exact owns local drafts and typed group interactions. The Nix rebuild, installer checks, 22 core tests and both browser suites passed. The installed output matches the package.

[Plan 07 — Remove the parallel library controller](completed/plan-07%20Remove%20the%20parallel%20library%20controller.md) is complete. Exact owns the interactions, restores keep saved entries by default and both browsers passed the checks. The illustrated guide and extension were published to main over SSH.

[Plan 08 — Match the web extension build command](completed/plan-08%20Match%20the%20web%20extension%20build%20command.md) is complete. The named Nix app supports custom destinations and preserves existing Chrome registrations.

[Plan 09 — Tighten the library layout](completed/plan-09%20Tighten%20the%20library%20layout.md) is complete. The centered library and tighter grip spacing passed responsive layout checks.

[Plan 10 — Open the library in browser sidebars](completed/plan-10%20Open%20the%20library%20in%20browser%20sidebars.md) is complete. Chrome and Firefox displayed the shared library beside the current page.

[Plan 11 — Respect browser tab groups](completed/plan-11%20Respect%20browser%20tab%20groups.md) is complete. Chromium and Firefox both saved and restored a named group with optional access.

[Plan 12 — Refine the narrow sidebar](completed/plan-12%20Refine%20the%20narrow%20sidebar.md) is complete. All narrow groups share one header layout. Chromium and Firefox passed the sidebar tests. See the [280 px capture](../../preview-compact.png).

[Plan 13 — Name new stacks locally](completed/plan-13%20Name%20new%20stacks%20locally.md) is complete. New unnamed stacks get a locally generated name on save. Both browser suites passed.

[Plan 14 — Tighten the list indent](completed/plan-14%20Tighten%20the%20list%20indent.md) is complete. Desktop titles align 64 px from the group edge. Sidebar favicons sit 3 px from the stripe.
