# Tabfold

Save a window of tabs to a searchable list in your current browser profile. Restore one page or a whole group later. Each browser keeps its own library. You can transfer a library with a local file.

![Tabfold with example groups](docs/preview.png)

[Date controls](docs/preview-dates.png) · [Settings](docs/preview-settings.png) · [Narrow layout](docs/preview-narrow.png) · [Project plans](docs/plans/README.md)

## Install on desktop

- **Chrome or Chromium** — Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the [dist/chrome](dist/chrome/) folder. Keep that folder in place. To update it after rebuilding, click **Reload** on the extension card and refresh any open Tabfold pages. See [Chrome’s installation instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).
- **Firefox 140 or newer** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select [tabfold-firefox.zip](dist/tabfold-firefox.zip). Firefox removes the [temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) at restart. Export a backup before restarting. For permanent installation in standard Firefox, [Mozilla must sign the package](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/). Unlisted signing lets you distribute it privately. Signing requires submitting the package to Mozilla. The local build does no uploading.

Build the folders and ZIPs from the checkout using [Rebuild and verify](#rebuild-and-verify) before installation.

## Use it

1. Right-click the Tabfold toolbar icon and choose **Open Tabfold**, or press **Alt+Shift+1**. This opens or focuses the library in the current window without saving or closing tabs. If the shortcut conflicts with another extension, change it at `chrome://extensions/shortcuts` or in Firefox under **Manage Extension Shortcuts**.
2. Save any unfinished work. **The toolbar button closes saved tabs by default.** To try it without closing anything, enable **Settings & privacy → Leave tabs open after saving**.
3. Click the toolbar button to save the current window. Select multiple tabs first to save just those tabs. You can also assign a separate shortcut to save only the active tab.
4. Click a page title to restore it or choose **Restore all** for the group. By default, Tabfold removes an entry when the browser creates its tab. The page may still fail to load. To retain entries, lock the group, enable **Keep saved entries after restoring**, or Ctrl-click or Command-click a title.

Tabfold saves HTTP and HTTPS addresses and titles. It skips private, pinned, hidden and audible tabs, pending navigations reported by the browser, URLs with embedded usernames or passwords, and nondefault Firefox cookie stores when identified. It cannot restore unsaved form contents, scroll position, browser history, native tab groups or container identity.

- Use **Today**, **This week** and the monthly sections to browse by when you saved each group. Weeks begin on Monday in your local time zone. Fold a group with the chevron. Click its name to rename it.
- Open the calendar beside search. **Jump to** takes you to a visible section or group. **Filter by date range** includes both dates. Leave either end blank for an open range. Click the displayed range to clear it.
- Star a group to include it in **Starred**. Use **×** to remove a saved entry or the group menu to delete a group. Lock a group to prevent removal and retain entries on restore.
- Drag tabs to reorder them or move them between unlocked groups. Drop a tab on a group heading to append it. Drag groups to reorder them within a date section.
- If the toolbar shows **!**, a save failed. Check the open tabs and export a backup before troubleshooting. Tabfold waits for local storage to accept the group before asking the browser to close tabs. It rechecks each tab’s URL, window and eligibility before closing it.

## Search saved tabs

Press **/** to search and **Escape** to clear the field. Newer groups appear first. Within each group, literal hits rank above abbreviations and minor typos. Search looks at titles, URLs and group names. Try `sbgrd` or `subgird` to find “Subgrid”.

Use quotes for a literal phrase. Combine conditions with spaces or uppercase `AND`.

```text
title:"title" AND url:"/anypartofurl" AND before:2026/02/23
```

- `title:` and `url:` match a substring of the same saved tab. Both ignore case and accents. URLs include paths, query strings and fragments. You can search the original address or decoded text.
- `before:2026/02/23` means saved before local midnight at the start of February 23. February 22 is included. The calendar’s **Through** date is inclusive.
- The search also respects **Starred** and the calendar range. Invalid dates and incomplete clauses display an error.
- Search temporarily expands matching groups. **Restore matches** opens only the visible results. Clear the search to return to saved folds and manual ordering before dragging tabs or groups.

## Control your data

- **Back up or migrate** — Choose **Import & export → Download JSON**. This saves groups, names, dates, stars, locks, folds and order. Preferences and favicon data stay with the profile. In the other browser, select the file and choose **Add groups**. Imports add groups to your library and preserve duplicates.
- **Move from OneTab** — Paste its text export or choose a local text file. Each line contains a URL, optionally followed by ` | ` and the title. Blank lines separate groups. Unsupported addresses cause the entire import to fail. Review URLs before restoring imported groups.
- **Erase** — Open **Settings & privacy → Erase library and reset settings** and confirm. This clears Tabfold’s local storage, including locked groups. Delete downloaded backups separately. Browser history, other profiles and operating system backups are independent.

Full URLs can contain private searches, invitation links or access tokens. Tabfold adds no encryption to profile data or backups. Keep exports in a private location. Back up before removing the extension or moving the unpacked folder.

## Inspect the code

[Expo Exact](https://github.com/expo/exact) runs the [interactive library](src/ui/app.contract). Its keyed lists update sections, groups and tabs when storage changes. Exact handles the query, date filters, menus, dialogs, switches and commands.

- The [TypeScript app module](src/ui/app.ts) streams local data into Exact and runs commands against the current library. It uses [search](src/lib/search.ts) to select and rank matching tabs. It checks the selection and group locks again before removal.
- The [browser integration](src/ui/library.ts) handles native file selection, drag and drop, focus, scrolling, keyboard shortcuts, icon fallback and messages from the toolbar.
- The [build adapter](src/build/exact-ui.ts) puts Exact’s activation script in a packaged file and preserves its position in the page. It removes generated inline styles so [local CSS](src/ui/library.css) controls the layout. It requires an empty HTTP source table, replaces the compiler’s unused network call with a rejected promise and checks the remaining imports and scripts. [Vite](src/build/vite.config.ts) packages the result for both browsers.

Tabfold has no telemetry, account service, cloud sync or custom update server.

- The [manifest](src/manifest.json) requests `tabs` to read titles and URLs, `storage` to persist local data and `contextMenus` to add **Open Tabfold** to the toolbar menu. The tabs permission can read other open tabs. Tabfold queries them in response to user actions. It has no site permissions, content scripts or browsing-history listener.
- [Toolbar actions](src/background.ts) use [local storage](src/lib/core.ts). Tabfold accepts small raster icons supplied by the browser. Chrome also uses the [favicon permission](https://developer.chrome.com/docs/extensions/how-to/ui/favicons) to look up icons in the browser. The [app module](src/ui/app.ts) can display [bundled icons](assets/icons/) or a generic fallback. It never fetches icons from a site or an external service. [Asset credits and licenses](assets/licenses.txt) ship with both builds.
- The content security policy blocks network connections and permits images from the extension and data URLs. Restoring a tab makes the browser visit the destination normally. The browser's own telemetry, other extensions and local access to your profile are outside Tabfold's control.

## Rebuild and verify

Run these commands from `projects/webext.tabfold`. The [flake](flake.nix) pins Bun, Expo Exact, its Rust toolchain source and Alejandra. The [build runner](default.nix) installs dependencies from `bun.lock` with install scripts disabled, type-checks TypeScript, compiles Exact and Vite, runs the core tests and prints ZIP checksums.

The first run builds the [Exact CLI](src/build/exact.nix) from the pinned source and reads the compiler version and WebAssembly target from that revision’s toolchain file. Subsequent runs reuse the compiler in the Nix store.

```sh
nix run .
sha256sum -c docs/SHA256SUMS
nix fmt -- --check default.nix flake.nix src/build/exact.nix
```

`nix run .` writes both extensions to `dist/`. Use `OUT_DIR="$(mktemp -d)" nix run . -- --browsers` to test an isolated build without changing the unpacked installation. `nix build` builds the runner itself. For individual commands, use `nix develop`, then `bun run build` or `bun test`. To regenerate the checked-in assets from their pinned libraries, run `bun run assets`.

### Test in real browsers

Install Chromium on PATH and set `FIREFOX` if the Firefox executable is outside PATH.

```sh
FIREFOX=/path/to/firefox nix run . -- --browsers
```

The [browser tests](src/tests/) use disposable profiles, a loopback server and synthetic pages. Firefox enables WebDriver system access only for the test process. The tests watch for HTTP and HTTPS requests from the monitored extension contexts during the tested interactions.

After an intentional change, review both builds before updating the release checksums with `sha256sum dist/tabfold-*.zip > docs/SHA256SUMS`.
