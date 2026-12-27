# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Build one paged Spark asset without modifying the training checkpoint."""
from pathlib import Path
import os
import subprocess
import sys

source = Path("scratch/model.ply")
source.symlink_to(Path("inputs/splat.ply").resolve())
subprocess.run([sys.argv[1], "--quick", "--rad", str(source.absolute())],
               env=dict(os.environ, RAYON_NUM_THREADS="8"), check=True)
Path("scratch/model-lod.rad").rename("outputs/preview.rad")
