#!/bin/bash
set -euo pipefail
plugin="$(cd "$(dirname "$0")" && pwd)"
cd "$plugin/../../.."
apple="$PWD/src/core/apple"
out="$PWD/build/quicklook"
mkdir -p "$out/swift-cache"
xcrun swiftc -O -module-cache-path "$out/swift-cache" "$plugin"/preview/Controls.swift "$plugin"/tests/ControlsTests.swift -o "$out/ControlsTests"
"$out/ControlsTests"
xcrun swiftc -O -module-cache-path "$out/swift-cache" "$apple"/Poster.swift "$plugin"/tests/PosterTests.swift -o "$out/PosterTests"
"$out/PosterTests" "$@"

build_video_test() {
    if [[ -n "${video_test_built:-}" ]]; then return; fi
    CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
    xcrun swiftc -O -module-cache-path "$out/swift-cache" -import-objc-header "$apple"/bridge/x5.h \
        "$apple"/Video.swift "$plugin"/tests/VideoTests.swift build/target/release/libinsta360_quicklook.a \
        -Xlinker -dead_strip -o "$out/VideoTests"
    video_test_built=1
}

# Synthetic transport checks do not require camera metadata or a card.
if [[ "${TEST_VIDEO_LAYOUTS:-}" == 1 ]]; then
    build_video_test
    front="$out/VID_20250101_120000_00_001.insv"
    rear="$out/VID_20250101_120000_10_001.insv"
    make_lens() {
        ffmpeg -v error -nostdin -y -f lavfi -i "color=c=$1:s=3840x3840:r=30" -t 0.3 \
            -c:v libx265 -preset ultrafast -x265-params pools=2:log-level=error -tag:v hvc1 -f mp4 "$2"
    }
    make_lens white "$front"
    make_lens black "$rear"
    ffmpeg -v error -nostdin -y -i "$front" -i "$rear" -map 0:v -map 1:v -c copy -f mp4 "$out/dual.insv"
    TEST_WHITE_FRONT=1 "$out/VideoTests" "$front" "$rear" "$out/dual.insv"
fi

proxies=()
for path in "$@"; do
    if [[ "$path" == *.[lL][rR][vV] ]]; then
        proxies+=("$path")
    fi
    if [[ "$path" == *.[iI][nN][sS][pP] ]]; then
        if [[ -z "${photo_test_built:-}" ]]; then
            CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
            xcrun swiftc -O -module-cache-path "$out/swift-cache" -import-objc-header "$apple"/bridge/x5.h \
                "$apple"/{Poster,Video,Viewport}.swift "$apple"/{LRV,Camera}.swift "$plugin"/preview/{Controls,PreviewProvider}.swift \
                "$plugin"/tests/PhotoTests.swift build/target/release/libinsta360_quicklook.a \
                -Xlinker -dead_strip -o "$out/PhotoTests"
            photo_test_built=1
        fi
        "$out/PhotoTests" "$path"
    fi
    if [[ "$path" == *.[iI][nN][sS][vV] ]]; then
        build_video_test
        "$out/VideoTests" "$path"
    fi
done

if (( ${#proxies[@]} )); then
    CARGO_HOME="${CARGO_HOME:-$PWD/build/cargo}" cargo build --locked --release -p insta360-quicklook
    xcrun swiftc -O -module-cache-path "$out/swift-cache" -import-objc-header "$apple"/bridge/x5.h \
        "$apple"/{Poster,Video}.swift "$apple"/LRV.swift "$plugin"/tests/LRVTests.swift build/target/release/libinsta360_quicklook.a \
        -Xlinker -dead_strip -o "$out/LRVTests"
    "$out/LRVTests" "${proxies[@]}"
fi
