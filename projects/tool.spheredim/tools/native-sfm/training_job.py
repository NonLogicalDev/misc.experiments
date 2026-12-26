"""Convert one trainer's status and log into measured viewer job fields."""
import math
import re
from pathlib import Path

_STEP = re.compile(
    r"step\s+(\d+)/(\d+)\s+\([^)]*\)\s+splats\s+(\d+)"
    r"\s+\[elapsed [\d:.]+\s*\|\s*ETA (\d+:\d{2}:\d{2}(?:\.\d+)?|--:--)\]"
)
_DEVICE = re.compile(r"^\s*\*\s*\[\d+\]\s+(.+?)(?:\s+\(|$)", re.MULTILINE)
_LOSS = re.compile(r"\brgb_loss=([\d.eE+-]+)(?=\s)")
_INITIAL = re.compile(r"\bssim=0(?:\.0+)?\s+psnr=0(?:\.0+)?(?:\s|$)")


def _loss_series(readings):
    """Compare two disjoint windows, accounting for irregular logging intervals."""
    samples = []
    width = 10
    for i, (step, value) in enumerate(readings, 1):
        window = readings[max(0, i - width):i]
        avg = sum(v for _, v in window) / len(window)
        samples.append(dict(step=step, value=value, smoothed=avg))
    delta = None
    if len(samples) >= 2 * width:
        recent = sum(s for s, _ in readings[-width:])
        prior = sum(s for s, _ in readings[-2 * width:-width])
        distance = (recent - prior) / width
        delta = 1000 * (samples[-1]["smoothed"] - samples[-1 - width]["smoothed"]) / distance
    stride = (len(samples) + 255) // 256
    return dict(label="RGB loss", samples=samples[:-1:stride] + samples[-1:], deltaPer1000=delta)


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

    samples, losses = [], []
    for match in _STEP.finditer(text):
        step, target, count = map(int, match.groups()[:3])
        if target != total or step > current:
            continue
        if samples and step <= samples[-1]["step"]:
            samples.clear()
            losses.clear()
        samples.append({"step": step, "splats": count})
        line = re.match(r"[^\r\n]*[\r\n]?", text[match.end():match.end()+512])[0]
        loss = _LOSS.search(line)
        if loss and not (step == 1 and _INITIAL.search(line)):
            try:
                value = float(loss[1])
            except ValueError:
                value = math.nan
            if math.isfinite(value) and value >= 0:
                losses.append((step, value))
        eta = match[4]
    if losses:
        job["loss"] = _loss_series(losses)
    if samples:
        job["splats"] = samples[-1]["splats"]
        # Bound the polling payload without losing the latest observation.
        stride = (len(samples) + 255) // 256
        job["samples"] = samples[:-1:stride] + samples[-1:]
        if running and current < total and eta != "--:--":
            hours, minutes, seconds = eta.split(":")
            job["etaSeconds"] = round(3600 * int(hours) + 60 * int(minutes) + float(seconds))
    return job
