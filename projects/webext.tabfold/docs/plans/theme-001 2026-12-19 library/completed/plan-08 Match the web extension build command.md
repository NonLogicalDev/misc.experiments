# Match the web extension build command

## Goal

Support `nix run .#run-webext-build ./dist` with a directly loadable Chrome folder and a printed Firefox ZIP path. Preserve the existing Chrome registration on updates.

## Assumptions and conditions

- R01 | rule | human | chat-be12f919c0e0 | Match the build command from Japanese Emoticons. Its DEVELOP.md and default.nix define the invocation, optional destination, direct Chrome output and Firefox path.
- R02 | rule | human | chat-be12f919c0e0 | Retain Nix builds, Bun and TypeScript, with packaging in default.nix. Preserve the SSH-only upstream from the previous plan. This request covers local build tooling.
- A01 | assumption | agent | chat-be12f919c0e0 | Treat parity as matching the named command, including a default of ./dist, arbitrary dedicated directories and updates. Keep the old install command for users who need both extracted extensions and archives.
- A02 | assumption | agent | chat-be12f919c0e0 | Preserve existing Chrome registrations and profile data. When the new command encounters the previous distribution, update its original contents alongside the directly loadable root. Keep both paths current on subsequent updates. A fresh destination needs only the unpacked Chrome files.
- A03 | assumption | agent | chat-be12f919c0e0 | Stage on the destination filesystem. Validate existing builds, reject symlinks or unrelated outputs and compare with the checked Nix package before exchanging directories. Exercise replacement, refusals and browser loading.
- A04 | assumption | agent | chat-be12f919c0e0 | Retain the existing optional --browsers verification and use the pinned local toolchain. Check on the available x86-64 Linux host. The reference project’s signing and platform support are separate from its build command.
- A05 | assumption | agent | chat-be12f919c0e0 | Keep the named build command independent of a development checkout. Retain the checkout check for --browsers because it invokes the project browser tests. Validate the staged Chrome path and packaged Firefox ZIP before replacement. The old installer checked only the Nix package.

## Work

- [x] Implement and document the command and compatibility behavior.
- [x] Check fresh installs, repeated upgrades, alternate paths, refusals and package contents.
- [x] Run the command on the project output and verify both browser packages.

## Results

The [build app](../../../../flake.nix) accepts an optional directory. The [installer](../../../../src/build/install.ts) refreshes existing registrations. Nix passed the fresh, replacement, invalid destination and upgrade tests. The exact command produced a loadable root, kept dist/chrome current and printed the Firefox ZIP path. A fresh directory with a space in its name matched the Nix Chrome package byte for byte. Both archive checksums passed.
