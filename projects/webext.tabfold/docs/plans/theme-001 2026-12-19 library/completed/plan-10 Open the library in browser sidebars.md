# Open the library in browser sidebars

## Goal

Open Tabfold beside the active page in the native Chrome side panel and Firefox sidebar. Keep the full library, toolbar saving behavior and existing shortcut.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | The selected view is the browser’s native sidebar beside the page. It is optional and should share the saved library with the full view.
- C01 | condition | external | chat-be12f919c0e0 | [Chrome sidePanel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) uses a manifest permission and an action initiated by the user. [Firefox sidebar_action](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action) supports opting out of automatic opening on install. [Firefox sidebarAction.open](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/open) requires a user action.
- A01 | assumption | agent | chat-be12f919c0e0 | Reuse library.html and the existing Exact contract, storage stream, locks and narrow styles. Expose an explicit toolbar context menu action that calls the browser API immediately. Only advertise it where the open method is available. Keep the sidebar closed on installation.
- A02 | assumption | agent | chat-be12f919c0e0 | A sidebar does not itself keep a browser window open. If closing all eligible pages would close the window, open a new tab before removing the pages. Avoid this in copy mode, when another tab is left or when using the full library.
- A03 | assumption | agent | chat-be12f919c0e0 | Verify the gesture handler with unit tests and test opening both native surfaces in disposable browser profiles. Check for the same live library, no automatic capture and no new site permissions. No installed personal profile changes.
- A05 | assumption | agent | chat-be12f919c0e0 | The initial Firefox test assumed closing the panel needed no gesture. Firefox 162 rejected that call. Both open and close now use test gestures. Browser tests verify native panel rendering, while unit tests exercise the toolbar menu handler. The personal profile was left alone.

## Work

- [x] Configure the native hosts, actions and safe save behavior.
- [x] Verify both browsers and document usage.

## Results

The [two manifests](../../../../src/build/vite.config.ts) use the same Exact library. Chromium displayed 18 entries and followed an update from the full library. Firefox loaded the packaged ZIP, displayed both saved fixtures in its sidebar without overflow and closed on request. [Tests](../../../../src/tests/core.test.ts) cover gesture dispatch, no capture on opening and window preservation on save. Both Nix builds passed 32 tests. The flake checks, Alejandra and both browser suites passed.
