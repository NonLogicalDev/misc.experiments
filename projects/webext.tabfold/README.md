# Tabfold

Save a window of tabs to a searchable list in your current browser profile. Restore one page or a whole group later. Each browser keeps its own library. You can transfer a library with a local file.

![Tabfold with example groups](preview.png)

## Install on desktop

- **Chrome or Chromium** — Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the [dist/chrome](dist/chrome/) folder. Keep that folder in place. To update it after rebuilding, click Reload on the extension card. See [Chrome’s installation instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).
- **Firefox 140 or newer** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select [tabfold-firefox.zip](dist/tabfold-firefox.zip). Firefox removes the [temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) at restart. Export a backup before restarting. For permanent installation in standard Firefox, [Mozilla must sign the package](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/). Unlisted signing lets you distribute it privately. Signing requires submitting the package to Mozilla. The local build does no uploading.

Build the folders and ZIPs from the checkout using [Rebuild and verify](#rebuild-and-verify) before installation.

## Use it

1. Right-click the Tabfold toolbar icon and choose **Open Tabfold**, or press **Alt+Shift+1**. This opens or focuses the library in the current window without saving or closing tabs. If the shortcut conflicts with another extension, change it at `chrome://extensions/shortcuts` or in Firefox under **Manage Extension Shortcuts**.
2. Save any unfinished work. **The toolbar button closes saved tabs by default.** To try it without closing anything, enable **Settings & privacy → Leave tabs open after saving**.
3. Click the toolbar button to save the current window. Select multiple tabs first to save just those tabs. You can also assign a separate shortcut to save only the active tab.
4. Click a page title to restore it or choose **Restore all** for the group. By default, Tabfold removes an entry when the browser creates its tab. The page may still fail to load. To retain entries, lock the group, enable **Keep saved entries after restoring**, or Ctrl-click or Command-click a title.

Tabfold saves HTTP and HTTPS addresses and titles. It skips private, pinned, hidden and audible tabs, pending navigations reported by the browser, URLs with embedded usernames or passwords, and nondefault Firefox cookie stores when identified. It cannot restore unsaved form contents, scroll position, browser history, native tab groups or container identity.

- Click a group title to rename it. Star a group to keep it at the top. Lock it to prevent ordinary deletion and retain entries on restore.
- Drag tabs to reorder them or move them between unlocked groups. Drop a tab on a group heading to append it. Drag a group above another to adopt its starred status and position.
- Press **/** to search names, page titles and URLs. Search shows entire matching groups, so **Restore all** still opens the entire group.
- If the toolbar shows **!**, a save failed. Check the open tabs and export a backup before troubleshooting. Tabfold waits for local storage to accept the group before asking the browser to close tabs. It rechecks each tab’s URL, window and eligibility before closing it.

## Control your data

- **Back up or migrate** — Choose **Import & export → Download JSON**. This saves groups, names, dates, stars and locks. Preferences stay with the profile. In the other browser, select the file and choose **Add groups**. Imports add groups to your library and preserve duplicates.
- **Move from OneTab** — Paste its text export or choose a local text file. Each line contains a URL, optionally followed by ` | ` and the title. Blank lines separate groups. Unsupported addresses cause the entire import to fail. Review URLs before restoring imported groups.
- **Erase** — Open **Settings & privacy → Erase library and reset settings** and confirm. This clears Tabfold’s local storage, including locked groups. Delete downloaded backups separately. Browser history, other profiles and operating system backups are independent.

Full URLs can contain private searches, invitation links or access tokens. Tabfold adds no encryption to profile data or backups. Keep exports in a private location. Back up before removing the extension or moving the unpacked folder.

## Inspect the code

The installed package contains seven files. [Expo Exact](https://github.com/expo/exact) compiles the [library, group and tab views](ui/app.contract) to static HTML. The [build adapter](exact-ui.js) turns the repeating views into templates. The [extension page](extension/library.html) supplies the native dialogs. [Vite](vite.config.js) bundles the modules without minification and produces a folder and ZIP for each browser. The build tools stay outside the extension.

Tabfold has no telemetry, account service, cloud sync, remote icons or custom update server.

- The [manifest](extension/manifest.json) requests [tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs#permissions) to read titles and URLs, [storage](https://developer.chrome.com/docs/extensions/reference/api/storage) to persist local data and [contextMenus](https://developer.chrome.com/docs/extensions/reference/api/contextMenus) to add **Open Tabfold** to the toolbar icon’s menu. The tabs permission is broad enough to inspect other open tabs. Tabfold queries tab metadata in response to user actions. It has no site permissions, content scripts or browsing-history listener.
- The content security policy blocks network connections and limits scripts, images and styles to the extension. [background.js](extension/background.js) registers toolbar and shortcut actions. [core.js](extension/core.js) handles storage, URL validation and tab operations. Restoring a link tells the browser to visit that address, which contacts the destination normally.
- [library.js](extension/library.js) renders titles as text and uses the browser’s file picker and local downloads. The browser’s own telemetry, sync settings, other extensions and local access to your profile are outside Tabfold’s control.

## Rebuild and verify

Run these commands from `projects/webext.tabfold` with Node.js 25 and npm. The build needs the `exact` executable on your PATH, in `.tools/exact`, or at the path in `EXACT_BIN`. The tested [Exact revision](https://github.com/expo/exact/tree/59013f502b3835ce0001032e059e48910c447a5d) uses Rust 1.100.1 with the wasm32-unknown-unknown target. To build the compiler from a checkout of that revision, run `cargo build --locked -p exact-cli --bin exact` there and point `EXACT_BIN` at its `target/debug/exact`.

```sh
npm ci --ignore-scripts
npm run build
npm test
sha256sum -c SHA256SUMS
```

Each build compiles the Contract views with Exact and packages both extensions. The checksums cover the release ZIPs. After an intentional change, inspect both builds before updating the checksums with `sha256sum dist/tabfold-*.zip > SHA256SUMS`.

The browser tests use disposable profiles, a loopback server and synthetic pages. They require desktop browser executables. The Firefox test enables WebDriver system access only on the test process to inspect the extension page.

```sh
npm run test:chromium
FIREFOX=/path/to/firefox npm run test:firefox
```

The tests exercise storage failure, navigation during capture, selection, restore failures, backup formats and permission checks. Browser tests check library behavior and watch for HTTP or HTTPS requests in the monitored extension contexts. These checks cover the tested paths. Review the source again after changes.
