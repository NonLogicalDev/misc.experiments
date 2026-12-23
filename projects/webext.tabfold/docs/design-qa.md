# Tabfold library review

The [Chromium capture](preview.png) at 1487 × 1058 CSS pixels uses seven sample groups, four folded groups and 18 visible entries. The latest capture shows December and November. The Today section appears only when it contains groups. The [fixture](../src/tests/preview.ts) contains synthetic tabs.

## Visual checks

- The first pass hid domains at 390 pixels, a P2 issue. The [narrow layout](preview-narrow.png) aligns each domain with the start of its title. Both row actions remain reachable.
- The first desktop pass had smaller titles and a wider favicon gutter. The revised layout uses 16 px Inter for titles, 19 px group names, 28 px rows and 36 px headings. The last group and local indicator fit in the reference viewport.
- Compared the toolbar, first group and favicon cells side by side at original size. The near-black background (#080b15), coral action (#ff694d), date rules, dark group headers and gold stars match the selected direction. The full library has no navigation sidebar. The [native browser panel](preview-sidebar.png) is optional.
- Intentional changes include right-aligned desktop domains, an always-visible remove button, the [date menu](preview-dates.png) and [settings switches](preview-settings.png). The calendar uses actual local weekdays. Packaged marks may differ from the mock logos. Unknown sites may use a generic icon.
- Checked long titles at widths from 220 to 1487 pixels and a group with 250 tabs. The page stayed within the viewport. Long titles truncate while the domain and remove action remain visible.
- The first interactive Exact build displayed some 48 px favicons at their original size. The packaged CSS now constrains them to 18 × 18 px. Chromium checks the rendered dimensions and the narrow layout keeps each icon inside its row.

## Interaction checks

Chromium and Firefox verified that starring a group preserves the existing tab elements. Both verified fuzzy search and combined title, URL and date queries. Chromium also verified invalid input feedback, temporary expansion of folded matches, date navigation, inclusive ranges, reversed dates, Starred, reset, rename, removal, cancellation, keyboard focus after removal, locking, a keyboard-operated switch, JSON download and reimport through the native file input. Firefox verified search, date filtering and reset, save and restore, locks, icon loading and import. Neither suite recorded a content security policy violation or observed HTTP or HTTPS requests from the monitored extension contexts. Both used disposable profiles.

## Product Design review

1. **Scan the list at 1920 px.** The previous full-width rows separated titles from domains and made the grip hard to associate with its tab. The toolbar and list now share a centered 1200 px limit. Group names and tab titles now start 64 px from the group edge, down from 102 px. The grip column remains 24 px wide. In narrow views, the favicon sits 3 px from the group stripe.
2. **Search at 820 px.** The old placeholder clipped mid-word. The shorter hint and separate shortcut fit. The domain column now scales with the list and stops growing at 270 px. The longest sample domain fits at this width.
3. **Use a narrow window at 390 px.** The domain sits directly below the title. The remove button stays at the right. Hover or focus reveals Open and keep saved. Long titles truncate.
4. **Open the native panel.** Chromium loaded the sample library in a real side panel and reflected a fold from the full library. Firefox showed two fixture tabs in its native sidebar and closed on a second gesture. Neither panel overflowed horizontally.

Chromium assertions cover alignment up to 2560 px. Screenshots and keyboard checks do not verify screen-reader experience or touch input.

## Restore defaults and search

The [settings capture](preview-settings.png) shows a fresh profile. Saving closes eligible tabs and restoring keeps the saved entries. Chromium and Firefox verified a normal restore, an explicit opt-out and Ctrl-click after opting out. The [search capture](preview-search.png) shows one matching tab out of eight with the title, URL and exclusive date filters applied together.

Chromium also verified native drag across groups, repeated toolbar notifications, a second selection of the same file and per-row favicon fallback. To regenerate the screenshots with synthetic data, run `SCREENSHOT="$PWD/docs/preview.png" nix run .#run-webext-build -- ./dist --browsers` from the project directory with Chromium and Firefox on PATH.

## Narrow sidebar review

Final result: passed

- **P1 resolved.** The old toolbar wrapped at 220 px and the group name disappeared. The new toolbar keeps search on its own line and the save controls at the bottom. Chromium verified the menus and last row at 220 px and the native Firefox sidebar passed the alignment check.
- **P2 resolved.** The first 280 px pass shortened three folded names. A thinner scrollbar and smaller header text through 310 px let all six names fit in the [final capture](preview-compact.png). Up to 275 px, the count uses digits with the full label available on hover.
- **Comparison.** Compared the 792 × 1985 reference scaled to fit 280 × 700 against two 280 × 700 Chromium captures at device scale factor 1. Checked the heading and first two rows at higher magnification. Both states use one dark header with the same controls. The title and domain start at the same point beside each favicon. The save action remains visible while scrolling.
- **Typography and spacing.** At 280 px, group names use 12 px Inter, page titles 13 px and domains 11 px. The 37 px rows keep the title and domain together. Longer page titles truncate and retain their full URL on hover.
- **Color, images and content.** The navy surface, coral controls, purple rule and gold stars match the reference. Icons use local assets. Native groups use their saved colors. The sample uses real date sections, so Reading list appears under November and the date ranges take more space. The mockup used shorter titles.
- **Regression checks.** Chromium compared heading geometry before and after folding. The full library, settings, search and date captures matched the previous desktop build byte for byte.

- [x] Check visible names and aligned rows from 220 to 390 px.
- [x] Check folding, lock controls, settings, import, dates and bottom clearance.
- [x] Verify native sidebars and desktop layout.
