# Refine the narrow sidebar

## Goal

Improve the narrowest native sidebar sizes without changing the desktop layout.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Improve the super narrow view and keep the existing compact style, favicons, domains and removal controls.
- A01 | assumption | agent | chat-be12f919c0e0 | Treat windows of 320 CSS pixels and less as the main problem. Inspect real extension captures at 220, 240, 280 and 320 px, and compare with the 390 px layout. Use synthetic data only.
- A02 | assumption | agent | chat-be12f919c0e0 | Keep the same Exact components, order and commands. Prioritize recognizable titles and reachable actions. Check popovers, long labels and the new setting as well as the list. Keep desktop styling and the local installation path.
- R02 | rule | human | chat-be12f919c0e0 | Explore layouts with Product Design before implementing. Use the second initial concept as the basis for refinement.
- A03 | assumption | agent | chat-be12f919c0e0 | Revise A02 to allow changing control order at narrow widths. Retain search first and a native group color stripe. Test alternatives for row density and folded groups with right-aligned domains. Compare at 280 px. Treat mockup icons and counts as illustrative and verify against the actual data before shipping.

## Work

- [x] Inspect the narrow extension and compare three layout ideas.
- [ ] Choose a refined layout and implement it in the shared library.
- [ ] Verify browser behavior, overflow and the shipped captures.
