# Tighten the library layout

## Goal

Audit the shipped extension at wide, intermediate and narrow widths. Bound the list and reduce the gap between the grip and title while retaining the compact existing theme.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Cap the listing width, use Product Design to identify inconsistencies and remove excess space between the drag grip and title. Preserve the compact layout, right-aligned domains, favicons and visible removal controls.
- A01 | assumption | agent | chat-be12f919c0e0 | Use the real extension in the existing Chromium test fixture because it needs extension storage and browser APIs. Use disposable profiles and synthetic pages. Compare fresh captures at 1920, 820 and 390 CSS pixels. Keep the audit inline and in the visual review.
- A02 | assumption | agent | chat-be12f919c0e0 | Try a centered 1200 px cap for the list, toolbar and footer. Keep 28 px desktop rows and 18 px favicons. Align the date menu with the bounded content, keep group names and tab titles aligned and use a constant grip width instead of a viewport-relative column.
- A03 | assumption | agent | chat-be12f919c0e0 | The 820 px capture clips the search hint. Use a shorter hint and give the shortcut its own position. The narrow save and restore controls become icon-only. Preserve the accessible names and add tooltips. Keep search behavior unchanged.
- A04 | assumption | agent | chat-be12f919c0e0 | Keep the existing colors and structure. Refresh the affected README screenshots and ZIP checksums once both browser builds pass. No remote publication was requested for these changes.
- A05 | assumption | agent | chat-be12f919c0e0 | Confirmed the 1200 px limit in desktop captures. A long query scrolled inside the narrower field. Keep support for long clauses and use a shorter three-filter example in the screenshot so the complete query is visible. Both syntaxes have browser coverage.

## Work

- [x] Inspect baseline screenshots for wide, intermediate and narrow windows.
- [x] Verify geometry, drag, keyboard, popovers and horizontal overflow after the changes.
- [x] Review updated captures and document results and limits.

## Results

The [visual review](../../../design-qa.md) records changes and evidence at 1920, 820 and 390 px. The desktop distance between grip center and title fell from about 92 to 42 px. The [Chromium suite](../../../../src/tests/chromium.ts) verified alignment through 2560 px and overflow down to 320 px. Both browsers passed. Screen readers and touch input were not tested.
