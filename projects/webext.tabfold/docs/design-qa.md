# Tabfold library review

The [Chromium capture](preview.png) at 1487 × 1058 CSS pixels uses seven sample groups, four folded groups and 18 visible entries. The latest capture shows This week, December and November. The Today section appears only when it contains groups. The [fixture](../src/tests/preview.ts) contains synthetic tabs.

## Visual checks

- The first pass hid domains at 390 pixels, a P2 issue. The [narrow layout](preview-narrow.png) now keeps the right-aligned domain below the title and leaves both row actions reachable.
- The first desktop pass had smaller titles and a wider favicon gutter. The revised layout uses 16 px Inter for titles, 19 px group names, 28 px rows and 36 px headings. The last group and local indicator fit in the reference viewport.
- Compared the toolbar, first group and favicon cells side by side at original size. The near-black background (#080b15), coral action (#ff694d), date rules, dark group headers and gold stars match the selected direction. The full library has no navigation sidebar. The [native browser panel](preview-sidebar.png) is optional.
- Intentional changes include right-aligned domains, an always-visible remove button, the [date menu](preview-dates.png) and [settings switches](preview-settings.png). The calendar uses actual local weekdays. Packaged marks may differ from the mock logos. Unknown sites may use a generic icon.
- Checked long titles at widths from 320 to 1487 pixels and a group with 250 tabs. The page stayed within the viewport. Long titles truncate while the domain and remove action remain visible.
- The first interactive Exact build displayed some 48 px favicons at their original size. The packaged CSS now constrains them to 18 × 18 px. Chromium checks the rendered dimensions and the narrow layout keeps each icon inside its row.

## Interaction checks

Chromium and Firefox verified that starring a group preserves the existing tab elements. Both verified fuzzy search and combined title, URL and date queries. Chromium also verified invalid input feedback, temporary expansion of folded matches, date navigation, inclusive ranges, reversed dates, Starred, reset, rename, removal, cancellation, keyboard focus after removal, locking, a keyboard-operated switch, JSON download and reimport through the native file input. Firefox verified search, date filtering and reset, save and restore, locks, icon loading and import. Neither suite recorded a content security policy violation or observed HTTP or HTTPS requests from the monitored extension contexts. Both used disposable profiles.

## Product Design review

1. **Scan the list at 1920 px.** The previous full-width rows separated titles from domains and made the grip hard to associate with its tab. The toolbar and list now share a centered 1200 px limit. The distance from grip center to title fell from about 92 px to 42 px. The grip column stays 24 px wide on desktop.
2. **Search at 820 px.** The old placeholder clipped mid-word. The shorter hint and separate shortcut fit. The domain column now scales with the list and stops growing at 270 px. The longest sample domain fits at this width.
3. **Use a narrow window at 390 px.** The right-aligned domain remains below the title. The two action columns now measure 24 px each. Save and restore have tooltips when their labels are hidden. Long titles still truncate.
4. **Open the native panel.** Chromium loaded the sample library in a real side panel and reflected a fold from the full library. Firefox showed two fixture tabs in its native sidebar and closed on a second gesture. Neither panel overflowed horizontally.

Chromium assertions cover alignment up to 2560 px. Screenshots and keyboard checks do not verify screen-reader experience or touch input.

## Restore defaults and search

The [settings capture](preview-settings.png) shows a fresh profile. Saving closes eligible tabs and restoring keeps the saved entries. Chromium and Firefox verified a normal restore, an explicit opt-out and Ctrl-click after opting out. The [search capture](preview-search.png) shows one matching tab out of eight with the title, URL and exclusive date filters applied together.

Chromium also verified native drag across groups, repeated toolbar notifications, a second selection of the same file and per-row favicon fallback. To regenerate all six screenshots with synthetic data, run `SCREENSHOT="$PWD/docs/preview.png" nix run .#run-webext-build -- ./dist --browsers` from the project directory with Chromium and Firefox on PATH.
