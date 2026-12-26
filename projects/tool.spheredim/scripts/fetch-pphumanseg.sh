#!/bin/sh
# OpenCV Zoo PP-HumanSeg, pinned to the Git LFS object in this revision.
set -eu
if [ "$#" -ne 1 ]; then echo "Usage: $0 OUTPUT_DIRECTORY" >&2; exit 2; fi
mkdir -p "$1"
dest="$1/pphumanseg.onnx"
digest=552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24
check() {
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$1" | cut -d ' ' -f 1)
  else
    actual=$(shasum -a 256 "$1" | cut -d ' ' -f 1)
  fi
  if [ "$digest" != "$actual" ]; then echo "PP-HumanSeg SHA-256 mismatch" >&2; exit 1; fi
}
if [ -e "$dest" ]; then
  check "$dest"
else
  temp=$(mktemp "$1/.pphumanseg.XXXXXXXX")
  trap 'rm -f "$temp"' EXIT
  curl -fsSL --retry 2 -o "$temp" 'https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/human_segmentation_pphumanseg/human_segmentation_pphumanseg_2023mar.onnx'
  check "$temp"
  ln "$temp" "$dest"
fi
printf '%s\n' "$dest"
