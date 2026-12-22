# Refine the narrow sidebar

## Goal

Improve the narrowest native sidebar sizes without changing the desktop layout.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Improve the super narrow view and keep the existing compact style, favicons, domains and removal controls.
- A01 | assumption | agent | chat-be12f919c0e0 | Treat windows of 320 CSS pixels and less as the main problem. Inspect real extension captures at 220, 240, 280 and 320 px, and compare with the 390 px layout. Use synthetic data only.
- A02 | assumption | agent | chat-be12f919c0e0 | Keep the same Exact components, order and commands. Prioritize recognizable titles and reachable actions. Check popovers, long labels and the new setting as well as the list. Keep desktop styling and the local installation path.
- R02 | rule | human | chat-be12f919c0e0 | Explore layouts with Product Design before implementing. Use the second initial concept as the basis for refinement.
- A03 | assumption | agent | chat-be12f919c0e0 | Revise A02 to allow changing control order at narrow widths. Retain search first and a native group color stripe. Test alternatives for row density and folded groups with right-aligned domains. Compare at 280 px. Treat mockup icons and counts as illustrative and verify against the actual data before shipping.
- R03 | rule | human | chat-be12f919c0e0 | In narrow views, align page titles and domains on the same side. This supersedes A03 on domain alignment. Keep right-aligned domains for the desktop table.
- A04 | assumption | agent | chat-be12f919c0e0 | Stack both lines flush left beside the favicon. Keep the remove button at the far right. Reserve enough space for group names by moving secondary controls into the group menu. Compare with long sample titles at 240 px and confirm alignment at 220, 240, 280 and 320 px before shipping.
- C01 | condition | external | chat-be12f919c0e0 | At 220 px the current toolbar wraps and the group name disappears. At 240 px the name shows only one letter. Verify full group names at these widths against the Browser internals fixture.
- R04 | rule | human | chat-be12f919c0e0 | Use the third concept with the supplied single-row dark group heading for every group, expanded or folded. Keep the star, name, count, restore and menu in the same order.
- A05 | assumption | agent | chat-be12f919c0e0 | Apply the chosen layout at the existing 590 px breakpoint for stacked rows. Keep desktop geometry. Move locking into the narrow group menu, show the separate open-and-keep action on hover or focus and retain drag from the row. Shorten counts to numbers where necessary, preserve the full label and truncate long names last.
- A06 | assumption | agent | chat-be12f919c0e0 | Pin the existing save action to the bottom and put import, export and save preferences in the adjacent menu. Use the bundled icons and font. Show original native colors on saved groups and a lavender line for other expanded groups. Check disposable browser profiles and refresh the existing installation directory.
- A07 | assumption | agent | chat-be12f919c0e0 | Keep the regular 13 px page title in narrow views. Use 12 px group names through 310 px and numeric counts through 275 px. Hide the date range through 275 px. Allow fractional browser coordinates to differ by less than one CSS pixel at viewport edges.
- C02 | condition | external | chat-be12f919c0e0 | Chromium rendered fractional positions on the test display. The first 280 px capture abbreviated three folded names. Adjusted header spacing and scrollbar width and verified all six sample names in the final 280 px capture.

## Work

- [x] Inspect the narrow extension and compare three layout ideas.
- [x] Choose a layout with aligned titles and domains and implement it in the shared library.
- [x] Verify browser behavior, overflow and the shipped captures.

Alejandra, flake checks, the repeat build, 36 tests, both disposable browser suites, installed directory comparisons and both archive checksums passed. The [visual review](../../../design-qa.md#narrow-sidebar-review) records the findings. Reload the existing Chrome extension to pick up the new files.
