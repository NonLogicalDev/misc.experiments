#!/bin/bash
# Run the iOS selection and thumbnail code on the Mac without installing an app.
set -euo pipefail
cd "$(dirname "$0")/../../.."
mkdir -p build/ios/cache
xcrun swiftc -O -module-cache-path build/ios/cache src/core/apple/{Gamepad,tests/GamepadTests}.swift -o build/ios/GamepadTests
build/ios/GamepadTests
cargo build --locked --release -p insta360-quicklook
xcrun swiftc -O -module-cache-path build/ios/cache -import-objc-header src/core/apple/bridge/x5.h \
    src/core/apple/{Poster,Video,Viewport}.swift src/viewer/ios/{app/MediaFiles,shared/MediaImage,tests/MediaTests}.swift \
    build/target/release/libinsta360_quicklook.a -Xlinker -dead_strip -o build/ios/MediaTests
build/ios/MediaTests "$@"
