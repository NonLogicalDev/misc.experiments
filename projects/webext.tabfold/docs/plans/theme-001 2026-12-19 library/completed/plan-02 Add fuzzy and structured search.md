# Add fuzzy and structured search

## Goal

Find a tab by abbreviated words or a minor typo. Prefer newer saved groups. Support literal title and URL clauses joined with AND and an exclusive before date in local time. Keep the original order when search clears.

## Work

- [x] Match ordinary terms fuzzily and rank results without rewriting the library.
- [x] Parse field filters and surface incomplete or invalid input in the Exact interface.
- [x] Verify same-tab matching, ordering, calendar intersections and recovery from invalid input. Run Bun and both browser suites. Rebuild and compare checksums.

## Results

All 18 Bun tests passed. Chromium and Firefox exercised fuzzy matching and combined field clauses with synthetic pages. Chromium also verified recovery from an invalid date. A second Nix build reproduced both [ZIP checksums](../../../SHA256SUMS). See the [search guide](../../../../README.md#search-saved-tabs) for examples.
