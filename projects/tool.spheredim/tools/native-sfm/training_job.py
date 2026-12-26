"""Convert one trainer's status and log into measured viewer job fields."""
import re
from pathlib import Path

_STEP = re.compile(
    r"step\s+(\d+)/(\d+)\s+\([^)]*\)\s+splats\s+(\d+)"
    r"\s+\[elapsed [\d:.]+\s*\|\s*ETA (\d+:\d{2}:\d{2}(?:\.\d+)?|--:--)\]"
)
_DEVICE = re.compile(r"^\s*\*\s*\[\d+\]\s+(.+?)(?:\s+\(|$)", re.MULTILINE)


def training_job(state, log, name, *, checkpoint=None, save_every=None, resolution=None):
    """Only report previews confirmed by the publisher and samples from this run."""
    job = {"log": name}
    if resolution:
        job["resolution"] = list(resolution)
    if checkpoint is not None:
        job["checkpoint"] = checkpoint
    if "elapsed_seconds" in state:
        job["elapsedSeconds"] = state["elapsed_seconds"]
    running = state["status"] == "running"
    current, total = state["current"], state["total"]
    if running and save_every and current < total:
        job["nextPreview"] = min((current // save_every + 1) * save_every, total)

    try:
        with Path(log).open("rb") as stream:
            header = stream.read(4096).decode(errors="replace")
            stream.seek(max(0, stream.seek(0, 2) - 512 * 1024))
            text = stream.read().decode(errors="replace")
    except OSError:
        return job
    device = _DEVICE.search(header)
    if device:
        job["gpu"] = device[1]

    samples = []
    for match in _STEP.finditer(text):
        step, target, count = map(int, match.groups()[:3])
        if target != total or step > current:
            continue
        if samples and step <= samples[-1]["step"]:
            samples.clear()
        samples.append({"step": step, "splats": count})
        eta = match[4]
    if samples:
        job["splats"] = samples[-1]["splats"]
        # Bound the polling payload without losing the latest observation.
        stride = (len(samples) + 255) // 256
        job["samples"] = samples[:-1:stride] + samples[-1:]
        if running and current < total and eta != "--:--":
            hours, minutes, seconds = eta.split(":")
            job["etaSeconds"] = round(3600 * int(hours) + 60 * int(minutes) + float(seconds))
    return job
