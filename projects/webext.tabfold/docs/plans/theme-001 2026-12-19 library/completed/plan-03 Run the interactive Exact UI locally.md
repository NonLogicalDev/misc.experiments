# Run the interactive Exact UI locally

## Goal

Let Exact render live saved groups and manage view state and controls. Use a trusted TypeScript source for browser APIs and local computations. Preserve the existing content security policy, local data and library behavior in both browsers.

## Work

- [x] Compile keyed list views and actions. Package scripts and CSS locally without dynamic code execution or new permissions.
- [x] Connect storage updates, search, mutations and browser actions to the Exact views. Keep native integration separate.
- [x] Test the candidate in an isolated output directory. Verify that browser storage updates change the live list, the existing features still work, and the policy blocks external access.
- [x] Check the desktop and narrow layouts and reproduce both ZIPs before updating the unpacked build.

## Results

The [Exact contract](../../../../src/ui/app.contract) drives the live list and interactions. The [app module](../../../../src/ui/app.ts) supplies browser data and commands. The [adapter](../../../../src/build/exact-ui.ts) packages the runtime with no HTTP sources or inline code.

All 20 Bun tests and both browser suites passed. Both browsers retained tab nodes when a star changed. The [visual review](../../../design-qa.md) covers the desktop and narrow layouts. Both isolated builds matched the unpacked build and both [ZIP checksums](../../../SHA256SUMS). Reload Tabfold in Chrome to activate the rebuilt files.
