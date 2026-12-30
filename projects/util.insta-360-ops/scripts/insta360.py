#!/usr/bin/env -S uv run --locked
"""Build the local Rust programs on demand, then hand over the terminal."""

import argparse
import os
from pathlib import Path
import plistlib
import shlex
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]


def current_linux_viewer(binary: Path) -> bool:
    """Skip Cargo on file opens when all inputs in its dep-info are current."""
    try:
        built = binary.stat().st_mtime_ns
        target, inputs = binary.with_suffix(".d").read_text().split(": ", 1)
        if target != str(binary) or not inputs.strip():
            return False
        paths = [ROOT / "Cargo.lock", ROOT / "Cargo.toml", ROOT / ".cargo/config.toml",
                 ROOT / "src/viewer/Cargo.toml", ROOT / "src/core/Cargo.toml"]
        paths.extend(Path(name) for name in shlex.split(inputs))
        return all(path.stat().st_mtime_ns <= built for path in paths)
    except (OSError, ValueError):
        return False


def build(binary: str) -> Path:
    output = ROOT / "build" / "target"
    executable = output / "release" / binary
    if sys.platform == "linux" and binary == "insta360-viewer" and current_linux_viewer(executable):
        return executable
    os.environ.setdefault("CARGO_HOME", str(ROOT / "build" / "cargo"))
    result = subprocess.run(
        ["cargo", "build", "--quiet", "--locked", "--release", "--package", binary, "--target-dir", output],
        cwd=ROOT,
    )
    if result.returncode:
        raise SystemExit(result.returncode)
    return executable


def bundle_icon(contents: Path) -> None:
    source = ROOT / "src/viewer/assets/Viewer.png"
    iconset = ROOT / "build/Viewer.iconset"
    iconset.mkdir(exist_ok=True)
    for size in (16, 32, 128, 256, 512):
        for scale, suffix in ((1, ""), (2, "@2x")):
            target = iconset / f"icon_{size}x{size}{suffix}.png"
            subprocess.run(
                ["sips", "-Z", str(size * scale), source, "--out", target],
                check=True, stdout=subprocess.DEVNULL,
            )
    resources = contents / "Resources"
    resources.mkdir(exist_ok=True)
    subprocess.run(["iconutil", "-c", "icns", iconset, "-o", resources / "Viewer.icns"], check=True)


def bundle(viewer: Path) -> None:
    """Package the viewer. Finder does not inherit the interactive shell PATH."""
    app = ROOT / "build" / "Insta360 Viewer.app"
    contents = app / "Contents"
    macos = contents / "MacOS"
    macos.mkdir(parents=True, exist_ok=True)
    bundle_icon(contents)
    paths = []
    for tool in ("ffmpeg", "ffprobe"):
        binary = shutil.which(tool)
        if not binary:
            raise SystemExit(f"Missing {tool} on PATH")
        paths.append(str(Path(binary).absolute().parent))
    camera_types = {"insp": "Insta360 panoramic photo", "insv": "Insta360 panoramic video", "lrv": "Insta360 proxy video"}
    info = {
        "CFBundleName": "Insta360 Viewer",
        "CFBundleExecutable": viewer.name,
        "CFBundlePackageType": "APPL",
        "CFBundleIdentifier": "dev.nonlogical.Insta360Viewer",
        "CFBundleIconFile": "Viewer.icns",
        "CFBundleVersion": "22",
        "CFBundleShortVersionString": "0.9.11",
        "NSHighResolutionCapable": True,
        "LSEnvironment": {"PATH": ":".join(dict.fromkeys([*paths, "/usr/bin", "/bin"]))},
        "UTImportedTypeDeclarations": [{
            "UTTypeIdentifier": f"com.insta360.{ext}",
            "UTTypeDescription": description,
            "UTTypeConformsTo": ["public.data"],
            "UTTypeTagSpecification": {"public.filename-extension": [ext]},
        } for ext, description in camera_types.items()],
        "CFBundleDocumentTypes": [{
            "CFBundleTypeName": description,
            "LSItemContentTypes": [f"com.insta360.{ext}"],
            "CFBundleTypeRole": "Viewer",
            "LSHandlerRank": "Alternate",
        } for ext, description in camera_types.items()],
    }
    (contents / "Info.plist").write_bytes(plistlib.dumps(info))
    # Replace by rename so an already running instance keeps its original executable.
    staging = app.parent / (viewer.name + ".new")
    shutil.copy(viewer, staging)
    staging.replace(macos / viewer.name)
    # Older generated bundles shipped a second executable for camera playback.
    (macos / "insta360-ops").unlink(missing_ok=True)
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    print(app)


def main() -> None:
    args = sys.argv[1:]
    view = args[:1] == ["view"]
    if view:
        parser = argparse.ArgumentParser(prog="insta360 view", description="Open Insta360 Viewer.")
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument("file", nargs="?")
        mode.add_argument("--bundle", action="store_true", help="Build a local macOS app without launching it")
        options = parser.parse_args(args[1:])
        if options.bundle and sys.platform != "darwin":
            parser.error("--bundle creates a macOS app and requires macOS")
        developer = Path("/Applications/Xcode.app/Contents/Developer")
        if developer.is_dir():
            os.environ.setdefault("DEVELOPER_DIR", str(developer))
        viewer = build("insta360-viewer")
        if options.bundle:
            bundle(viewer)
            return
        os.execv(viewer, [viewer, *([options.file] if options.file else [])])
    cli = build("insta360-ops")
    os.execv(cli, [cli, *(args or ["--help"])])


if __name__ == "__main__":
    main()
