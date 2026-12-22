# Tabfold

Save a window of tabs as a group in **Chrome or Firefox**. Find the page you remember by a few letters, part of its URL or the week you saved it. Reopen just that page and keep the rest for later.

Each browser profile has its own library. Tabfold has no account, telemetry or cloud sync. You can move your groups between browsers with a local file.

[Install](#install) · [Search](#find-a-page) · [Back up or import](#back-up-or-import) · [Privacy](#what-stays-local) · [Build and test](#rebuild-and-verify)

![Tabfold showing starred and folded groups, favicons, page titles and right-aligned domains in a sample library](docs/preview.png)

## Install

Start with Git and a flake-enabled Nix installation on Linux. The [flake](flake.nix) targets x86-64 and ARM64 Linux. It supplies Bun, Vite and Expo Exact.

```sh
git clone git@github.com:NonLogicalDev/misc.experiments.git
cd misc.experiments/projects/webext.tabfold
nix run .#run-webext-build ./dist
```

Nix builds and tests both extensions. The command prints the unpacked Chrome directory and the Firefox ZIP path. You can leave off `./dist` to use that default or choose another dedicated directory. Updates replace its contents.

| Browser | Load Tabfold | After an update |
| --- | --- | --- |
| Chrome or Chromium | Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `dist/`. | Keep the folder in place. Click **Reload** on the extension card and refresh open Tabfold pages. |
| Firefox 140+ | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select the ZIP printed after **Firefox**. | Load the new ZIP. A temporary installation ends when Firefox restarts. Export a backup first. |

Already loaded `dist/chrome/`? Keep using that folder and click **Reload**. The installer updates it alongside the new root so Chrome keeps your existing extension identity and library.

See the [Chrome unpacked extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and [Firefox temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/). Permanent installation in standard Firefox requires [Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/). The build runs locally and never submits the package.

## Open the sidebar

Right-click the Tabfold toolbar icon and choose **Open Tabfold in sidebar**. Chrome opens its [side panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) and Firefox opens its [sidebar](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action). Both show the same saved groups as the full library in that browser profile. Opening the sidebar leaves the current page alone.

![Tabfold in the native Chromium side panel with the search field above the compact list](docs/preview-sidebar.png)

In a narrow sidebar, each domain sits under its title. The group heading keeps the same controls when you fold it.

- Click the triangle to restore a group without expanding it. Open **…** to lock, rename or delete it.
- Use **×** to remove a tab. Hover over a row or focus it with the keyboard to reveal **Open and keep saved**.
- The save button stays at the bottom. Its arrow opens **Import & export** and **Save settings**.

Search and restore a page without leaving the sidebar. Use the browser’s close control to dismiss it. If a save would close every page in the window, Tabfold opens a replacement tab first so the window stays open.

## Save a window and come back to it

**To look around without closing anything**, right-click the toolbar icon and choose **Open Tabfold**, or press **Alt+Shift+1**. This opens or focuses the library in the current window.

1. Save any unfinished work. **Clicking the toolbar icon saves and closes eligible tabs by default.** Select several tabs first to save just those. To leave the originals open, enable **Leave tabs open after saving** in **Settings & privacy**.
2. Tabfold gives unnamed groups a random name like **Brisk Badger** or **Lunar Lynx**. Click the name to change it. Star the group for quick access or lock it to prevent removal.
3. Click a title to open one page, or **Restore all** to open the group. **Tabfold keeps saved entries after restoring by default.** Existing profiles retain their stored setting.

![Default settings with Leave tabs open after saving off and Keep saved entries after restoring on](docs/preview-settings.png)

If you turn off **Keep saved entries after restoring**, Tabfold removes an entry once the browser creates its tab. The page may still fail to load. Locked groups and entries the browser could not open stay saved. Ctrl-click or Command-click a title to keep it for that restore.

Tabfold [picks names locally](src/lib/group-names.ts) without reading page content. It avoids names already in your library and keeps browser group names when **Respect browser tab groups** is on. Existing groups and imports keep their original names.

You can assign a shortcut for saving only the active tab or change a conflicting shortcut at `chrome://extensions/shortcuts` or in Firefox under **Manage Extension Shortcuts**.

### Keep browser tab groups

Turn on **Settings & privacy → Respect browser tab groups** to grant optional access. It starts off. Turning it off releases access and leaves previously saved groups intact.

- Saving creates one entry per browser group, plus one for ungrouped tabs. Selecting several tabs limits the save to those tabs, even within a group.
- **Restore all** recreates the group with its current name, original color and collapsed state. **Restore matches** groups only the search results. Clicking a single title opens that page on its own.
- JSON backups preserve these details. Text exports keep the groups separate but lose their names, colors and collapsed states.

## Find a page

Press **/** to search and **Escape** to clear the field. Plain words search titles, URLs and group names. Try `sbgrd` or `subgird` to find “Subgrid”. Newer groups come first. Within each group, literal matches rank above abbreviations and typos.

```text
title:"CSS" url:"/4" before:2026/12/20
```

![The title, URL and date query finds one of eight Browser internals tabs. Restore matches opens only CSS Subgrid.](docs/preview-search.png)

| Search | What it matches |
| --- | --- |
| `"variable fonts"` | The literal phrase. |
| `title:"CSS"` | A substring of the page title. |
| `url:"/docs/"` | Part of the full address, including paths, queries and fragments. You can use decoded text. |
| `before:2026/02/23` | Tabs saved before local midnight at the start of February 23. February 22 is included. |

Separate conditions with spaces or uppercase `AND`. Title and URL conditions must match the same tab. Both ignore case and accents. **Restore matches** opens only the visible results. Clear the search to restore the saved folds and manual order.

### Browse by date

![The date panel offers a jump menu and an inclusive range from December 15 to December 17](docs/preview-dates.png)

- **Jump to** a visible group or date section from the calendar beside search. Today appears first when it has entries. Weeks start on Monday. Older groups appear under their month.
- **Filter by date range** includes both endpoints. Leave either end blank for an open range. Combine dates with search and **Starred**. Click the displayed range to clear it.
- Drag a tab onto a group heading to append it, or onto a row to insert it there. Move tabs between unlocked groups and reorder groups within a date section. Use **×** to remove one entry.

<details>
<summary>See the library in a 390-pixel window</summary>

![A narrow window with each domain aligned to the left edge of its title](docs/preview-narrow.png)

</details>

## Back up or import

- **Back up** with **Import & export → Download JSON**. JSON preserves group names, dates, stars, locks, folds, order and duplicate entries. Preferences and favicon data stay in the profile.
- **Transfer to another browser** by choosing the saved file and clicking **Add groups**. Imports add groups, so importing twice creates duplicates.
- **Move from OneTab** by pasting its export or choosing a text file. Use one URL per line, optionally followed by ` | ` and the title. A blank line starts a group. An unsupported address stops the entire import. Review imported links before opening them.
- **Erase** with **Settings & privacy → Erase library and reset settings**. Confirming clears local storage, including locked groups. Downloaded backups, history and other profiles are separate.

Full URLs can contain private searches, invitation links or access tokens. Tabfold adds no encryption to profile data or backups. Store exports privately and back up before removing the extension or moving the unpacked folder.

## What stays local

Tabfold saves HTTP and HTTPS addresses and titles. It skips private, pinned, hidden and audible tabs, pending navigations reported by the browser, URLs with embedded credentials and nondefault Firefox cookie stores when identified. Unsaved form contents, scroll positions, browser history and container identity cannot be restored.

The [save operation](src/lib/core.ts) writes all groups before closing anything. It rechecks each tab’s URL, window and eligibility before closing it. If the toolbar shows **!**, check your open tabs and export a backup before troubleshooting.

| Permission | How Tabfold uses it |
| --- | --- |
| `tabs` | Read titles and URLs in response to your actions and reopen saved pages. This permission can read other open tabs. |
| `tabGroups` (optional) | Read group names, colors and collapsed states and recreate groups on restore. |
| `storage` | Save groups and preferences locally in this browser profile. |
| `contextMenus` | Open the library in a tab or beside the current page from the toolbar menu. |
| `sidePanel` (Chrome) | Show the local library beside the current page. |
| `favicon` (Chrome) | Look up [icons in the browser](https://developer.chrome.com/docs/extensions/how-to/ui/favicons). Both builds can use browser-provided raster data, [bundled icons](assets/icons/) and a generic fallback. |

The [manifest](src/manifest.json) requests no site access. The extension has no content scripts or history listener. Its content security policy blocks network connections and permits local images and data URLs. Tabfold never contacts an external favicon service. Opening a saved page visits its URL normally. Browser telemetry, other extensions and local access to the profile are outside Tabfold’s control.

## Inspect the code

- [Expo Exact](https://github.com/expo/exact) renders the [library](src/ui/app.contract). The contract owns keyed rows, shortcuts, filters, focus, dialogs, notices and restoration. Dialogs discard local drafts on dismissal.
- The [TypeScript app module](src/ui/app.ts) streams local storage and toolbar events into Exact. It handles file access, scrolling, downloads and typed commands. It checks [matching tabs](src/lib/search.ts) and group locks against current data before removal.
- The [native drag source](src/ui/drag.ts) sends row identities to Exact. The [reorder functions](src/lib/reorder.ts) check them again before moving a group or tab.
- The [build adapter](src/build/exact-ui.ts) packages Exact’s activation script and checks the shortcut dispatcher against its reviewed digest. It removes generated inline styles, requires an empty HTTP source table and disables the unused network call. [Vite](src/build/vite.config.ts) packages both extensions with [local CSS](src/ui/library.css) and [asset credits](assets/licenses.txt).

[Project plans](docs/plans/README.md) · [Visual review](docs/design-qa.md) · [Screenshot fixtures](src/tests/preview.ts)

## Rebuild and verify

Run these commands from `projects/webext.tabfold`.

```sh
nix build .
nix run .#install
sha256sum -c docs/SHA256SUMS
```

- `nix build .` builds and tests the [extension package](default.nix) in the Nix store. The `result` symlink contains `chrome/`, `firefox/`, `tabfold-chrome.zip` and `tabfold-firefox.zip`. Building leaves the checkout’s `dist/` and `node_modules/` alone.
- `nix run .#run-webext-build ./dist` copies the Chrome extension directly to the requested folder. On a fresh build it prints the Firefox ZIP in the Nix store. To keep a separate copy, save that ZIP before garbage collection.
- `nix run .#install` and `nix run .` copy both unpacked browsers and ZIPs into `dist/` for checksum verification. Switching between commands keeps existing load paths up to date.
- The [installer](src/build/install.ts) accepts a new or empty directory or a previous Tabfold build. It verifies writable copies against the Nix package before replacing the output. Updates need a filesystem that supports atomic directory exchange. Keep unrelated files outside the output folder.

The [flake](flake.nix) pins the toolchain. Nix fetches the [Bun lockfile](bun.lock) dependencies into a fixed-output cache and builds the [Exact and Contract tools](src/build/exact.nix) from pinned source. The extension build installs from that cache offline with lifecycle scripts disabled, checks TypeScript, compiles Exact and Vite, and runs the core tests. When the dependencies change, refresh the cache hash in [default.nix](default.nix) by building with `outputHash = lib.fakeHash;` and reviewing the hash Nix reports.

The build runs `contract types` before TypeScript checks the command handlers and library stream. To refresh the generated `src/ui/app.contract.d.ts` in your editor after editing the contract, run `nix develop -c bun run types`. Git ignores this file.

### Test and maintain the package

```sh
nix flake check
nix build . --rebuild
nix fmt -- --check default.nix flake.nix src/build/exact.nix
```

The flake check exercises fresh installation, updates, stale output removal and refusal to replace unexpected files or a symlink. The rebuild checks reproducibility. After an intentional release change, review both builds before updating the checksums with `sha256sum dist/tabfold-*.zip > docs/SHA256SUMS`.

To regenerate checked-in assets, enter `nix develop`, run `bun install --offline --ignore-scripts --frozen-lockfile --backend=copyfile` and then `bun run assets`.

### Test in real browsers

Put Chromium, Xvfb, `xvfb-run`, `xauth` and `xdotool` on PATH. The Chromium test handles the permission prompt on a private virtual display. Set `FIREFOX` if the Firefox executable is outside PATH.

```sh
FIREFOX=/path/to/firefox nix run .#run-webext-build -- ./dist --browsers
```

Both [browser suites](src/tests/) must pass against the staged Chrome folder and packaged Firefox ZIP before this command updates `dist/`. They use disposable profiles, a loopback server and synthetic pages. Firefox enables WebDriver system access only for the test process. The tests watch for HTTP and HTTPS requests from the monitored extension contexts during the tested interactions.
