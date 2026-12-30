#!/bin/bash
set -euo pipefail
cd "$SRCROOT/../../.."
export PATH="$HOME/.cargo/bin:$PATH"
case "$PLATFORM_NAME" in
    iphoneos) target=aarch64-apple-ios ;;
    iphonesimulator) target=aarch64-apple-ios-sim ;;
    *) echo "error: Unsupported platform $PLATFORM_NAME"; exit 1 ;;
esac
# Cargo also compiles host-side proc macros. Don't pass them Xcode's iOS SDK.
unset SDKROOT
export CARGO_TARGET_DIR="$PWD/build/target"
cargo build --locked --release -p insta360-quicklook --target "$target"
library="libinsta360_quicklook.a"
if ! cmp -s "$CARGO_TARGET_DIR/$target/release/$library" "$BUILT_PRODUCTS_DIR/$library"; then
    cp "$CARGO_TARGET_DIR/$target/release/$library" "$BUILT_PRODUCTS_DIR/$library"
fi
