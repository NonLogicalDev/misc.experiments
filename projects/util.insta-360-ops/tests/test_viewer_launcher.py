"""The Linux file-opening shortcut must not launch a stale build."""

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("launcher", ROOT / "scripts/insta360.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class ViewerLauncherTest(unittest.TestCase):
    def test_checks_native_shaders_and_manifest_changes(self):
        (ROOT / "build").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / "build") as directory:
            root = Path(directory)
            binary = root / "insta360-viewer"
            native = root / "linux.c"
            shader = root / "projection.glsl"
            manifest = root / "src/viewer/Cargo.toml"
            for file in (native, shader, manifest, root / "src/core/Cargo.toml",
                         root / ".cargo/config.toml", root / "Cargo.toml", root / "Cargo.lock"):
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch()
                os.utime(file, (1, 1))
            with patch.object(launcher, "ROOT", root):
                self.assertFalse(launcher.current_linux_viewer(binary))
                binary.touch()
                os.utime(binary, (2, 2))
                binary.with_suffix(".d").write_text(f"{binary}: {native} {shader}\n")
                self.assertTrue(launcher.current_linux_viewer(binary))
                for file in (native, shader, manifest):
                    os.utime(file, (3, 3))
                    self.assertFalse(launcher.current_linux_viewer(binary))
                    os.utime(file, (1, 1))
                shader.unlink()
                self.assertFalse(launcher.current_linux_viewer(binary))
