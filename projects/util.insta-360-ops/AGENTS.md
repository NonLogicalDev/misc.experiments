# util.insta-360-ops

- Run commands from this directory. Keep the CLI entry point in `scripts/insta360.py`.
- Keep generated files in `build/` and the uv environment in `.venv/`.
- Run `uv run --locked python -m unittest discover -s tests` before a checkpoint. Keep these tests hardware-free.
- Use the single installed `~/Applications/Insta360 Viewer.app` for UI checks. Keep its bundle ID stable so Finder
  keeps one Viewer registered. Avoid separate test apps and duplicate running instances.
