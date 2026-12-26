#!/bin/bash
set -euo pipefail
plugin="$(cd "$(dirname "$0")" && pwd)"
cd "$plugin/../../.."

out="$PWD/build/quicklook"
host="$out/Insta360 Quick Look.app"
preview="$host/Contents/PlugIns/Preview.appex"
thumbnail="$host/Contents/PlugIns/Thumbnail.appex"
mkdir -p "$thumbnail/Contents/MacOS" "$host/Contents/MacOS" "$preview/Contents/MacOS" "$out/swift-cache"
swift=(xcrun swiftc -O -target "$(uname -m)-apple-macosx13.0" -module-cache-path "$out/swift-cache")

CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
plutil -lint "$plugin"/{host,preview,thumbnail}/Info.plist "$plugin/shared/Sandbox.entitlements"
cp "$plugin"/host/Info.plist "$host/Contents/Info.plist"
cp "$plugin"/thumbnail/Info.plist "$thumbnail/Contents/Info.plist"
cp "$plugin"/preview/Info.plist "$preview/Contents/Info.plist"
"${swift[@]}" -module-name Preview -application-extension -parse-as-library \
    -Xlinker -e -Xlinker _NSExtensionMain -import-objc-header "$plugin"/bridge/x5.h "$plugin"/shared/{Poster,Video,Viewport}.swift \
    "$plugin"/preview/{LRV,Controls,PreviewProvider}.swift \
    build/target/release/libinsta360_quicklook.a -Xlinker -dead_strip -o "$preview/Contents/MacOS/Preview"
"${swift[@]}" -module-name Thumbnail -application-extension -parse-as-library \
    -Xlinker -e -Xlinker _NSExtensionMain "$plugin"/shared/Poster.swift "$plugin"/thumbnail/ThumbnailProvider.swift -o "$thumbnail/Contents/MacOS/Thumbnail"
"${swift[@]}" "$plugin"/host/Host.swift -o "$host/Contents/MacOS/Insta360QuickLook"
for bundle in "$preview" "$thumbnail" "$host"; do
    codesign --force --sign "${SIGN_IDENTITY:--}" --entitlements "$plugin"/shared/Sandbox.entitlements "$bundle"
done
codesign --verify --deep --strict "$host"
echo "$host"
