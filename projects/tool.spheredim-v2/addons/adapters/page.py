# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Build one paged Spark asset without modifying the training checkpoint."""
from pathlib import Path
import os
import shutil
import subprocess
import argparse

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("converter")
parser.add_argument("--quality", action="store_true")
parser.add_argument("--layout", type=Path, help="USDA layout for the published preview")
args = parser.parse_args()

source = Path("scratch/model.ply")
source.symlink_to(Path("inputs/splat.ply").resolve())
subprocess.run([args.converter, "--quality" if args.quality else "--quick", "--rad", str(source.absolute())],
               env=dict(os.environ, RAYON_NUM_THREADS="8"), check=True)
Path("scratch/model-lod.rad").rename("outputs/preview.rad")
if args.layout:
    shutil.copyfile(args.layout, "outputs/scene.usda")
