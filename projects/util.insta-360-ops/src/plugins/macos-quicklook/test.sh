#!/bin/bash
set -euo pipefail
plugin="$(cd "$(dirname "$0")" && pwd)"
cd "$plugin/../../.."
out="$PWD/build/quicklook"
mkdir -p "$out/swift-cache"
xcrun swiftc -O -module-cache-path "$out/swift-cache" "$plugin"/preview/Controls.swift "$plugin"/tests/ControlsTests.swift -o "$out/ControlsTests"
"$out/ControlsTests"
xcrun swiftc -O -module-cache-path "$out/swift-cache" "$plugin"/shared/Poster.swift "$plugin"/tests/PosterTests.swift -o "$out/PosterTests"
"$out/PosterTests" "$@"
proxies=()
for path in "$@"; do
    if [[ "$path" == *.[lL][rR][vV] ]]; then
        proxies+=("$path")
    fi
    if [[ "$path" == *.[iI][nN][sS][pP] ]]; then
        if [[ -z "${photo_test_built:-}" ]]; then
            CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
            xcrun swiftc -O -module-cache-path "$out/swift-cache" -import-objc-header "$plugin"/bridge/x5.h \
                "$plugin"/shared/{Poster,Video,Viewport}.swift "$plugin"/preview/{LRV,Controls,PreviewProvider}.swift \
                "$plugin"/tests/PhotoTests.swift build/target/release/libinsta360_quicklook.a \
                -Xlinker -dead_strip -o "$out/PhotoTests"
            photo_test_built=1
        fi
        "$out/PhotoTests" "$path"
    fi
    if [[ "$path" == *.[iI][nN][sS][vV] ]]; then
        if [[ -z "${video_test_built:-}" ]]; then
            xcrun swiftc -O -module-cache-path "$out/swift-cache" "$plugin"/shared/Video.swift "$plugin"/tests/VideoTests.swift -o "$out/VideoTests"
            video_test_built=1
        fi
        "$out/VideoTests" "$path"
    fi
done

if (( ${#proxies[@]} )); then
    CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
    xcrun swiftc -O -module-cache-path "$out/swift-cache" -import-objc-header "$plugin"/bridge/x5.h \
        "$plugin"/shared/{Poster,Video}.swift "$plugin"/preview/LRV.swift "$plugin"/tests/LRVTests.swift build/target/release/libinsta360_quicklook.a \
        -Xlinker -dead_strip -o "$out/LRVTests"
    "$out/LRVTests" "${proxies[@]}"
fi
