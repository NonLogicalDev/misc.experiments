default:
    @just --list

save:
    git add -A
    git commit -m "$(date) :: save"

git-sanitize:
    uv run scripts/clean-repo.py --force

git-sanitize-commit:
    uv run scripts/clean-repo.py --force

git-configure:
    git remote add origin git@github.com:NonLogicalDev/misc.experiments
    git fetch origin
    git branch --set-upstream-to=origin/main main

# Inspect, view and export Insta360 media.
[positional-arguments]
insta360 *args:
    @cd projects/util.insta-360-ops && exec ./scripts/insta360.py "$@"
