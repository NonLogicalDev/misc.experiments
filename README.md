# Nonlogical's Personal Projects

A ragtag collection of projects I am working on but am not yet ready to fully release.

## Python tooling

Use [uv](https://docs.astral.sh/uv/) for Python environments, dependencies, and first-party scripts. For development, projects with a `uv.lock` use their own lockfile; standalone scripts use `uv run --script`. Bazel-managed Python and Blender's embedded Python use their respective toolchains.

## Projects

- [app.file-census](projects/app.file-census)
  - Compare file inventories across disks and backups to identify duplicates and unique files.

- [app.sample-space](projects/app.sample-space)
  - Browse local audio samples on a map and group them by sound.

- [tool.poser](projects/tool.poser)
  - Translate pod definitions into Docker Compose services with podcompose.

- [webext.tabfold](projects/webext.tabfold)
  - Save, organize and restore tabs locally in Chrome and Firefox. Built with Vite and Expo Exact.

- [The missing lightweight Insta360 viewer](projects/util.insta-360-ops)
  - Open 360° footage on macOS, preview it in Finder with Quick Look and process whole folders with the cross-platform CLI.

- [tool.spheredim](projects/tool.spheredim)
  - Native 360-degree camera tracking and pose export.

- [tool.spheredim-v2](projects/tool.spheredim-v2)
  - Run reconstruction graphs and explore checkpoints, camera tracks, meshes and Gaussian splats.

- [tool.solidrecipe](projects/tool.solidrecipe)
  - A code-first CAD modeling experiment.

- [cli.macctl](projects/cli.macctl)
  - A macOS command-line tool for brightness and sleep controls.

- [vscode.nonlogical.stacked-git](projects/vscode.nonlogical.stacked-git)
  - A VSCode extension for stacked git.
  - Provides just enough UI to observe and lightly tend to Git Patch Stacks.

- [misc.git-utils](projects/misc.git-utils)
  - A collection of utility scripts for working with git.
  - Mostly scripts for working with stacked branches.

- [tool.quick-interview-runner](projects/tool.quick-interview-runner)
  - An experimental tool for running interviews use bazel.
  - Uses new fancy bazel module system.

- [tool.qemu-tools](projects/tool.qemu-tools)
  - A tool for building QEMU images without going crazy.
  - This project is an answer to the question what if QEMU was made like Docker?

- [tool.promql-builder](projects/tool.promql-builder)
  - A tool for building complex PromQL queries without going crazy.
  - This project is basically the answer to the question what if PromQL was made like shell
  - Or what if PromQL was made like Flux?
  - Or what if PromQL was made for humans

- [tool.pam-ussh-rs](projects/tool.pam-ussh-rs)
  - An experimental attempt to rewrite Uber's open source ussh PAM module in Rust.
  - Queries ssh-agent for certs and uses certs to determine if a user is eligible for sudo.
