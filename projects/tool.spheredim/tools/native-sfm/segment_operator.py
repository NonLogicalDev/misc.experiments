"""Infer person masks on synchronized X5 sensor crops. No projected camera views."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess

import cv2
import numpy as np


def infer(worker, image):
    ok, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 96])
    if not ok:
        raise ValueError("Cannot encode Vision input")
    worker.stdin.write(struct.pack("<I", jpeg.size))
    worker.stdin.write(jpeg.tobytes())
    worker.stdin.flush()
    width, height = struct.unpack("<II", worker.stdout.read(8))
    if not 0 < width * height <= image.shape[0] * image.shape[1] * 4:
        raise ValueError("Invalid Vision dimensions")
    result = np.frombuffer(worker.stdout.read(width * height), np.uint8)
    return cv2.resize(result.reshape(height, width), image.shape[1::-1])


def sensor_crops(pair):
    # The stick crosses the lower rim on each lens. Rotate the legs to meet
    # the torso for inference only. The original observations stay separate.
    if pair.shape != (1440, 2880, 3):
        raise ValueError("Expected two adjacent 1440px fisheye images")
    return np.vstack([pair[624:1384, 1680:2640], pair[624:1384, 240:1200][::-1, ::-1]])


def unpack(mask):
    if mask.shape != (1520, 960):
        raise ValueError("Unexpected mask dimensions")
    sensors = np.zeros((2, 1440, 1440), np.uint8)
    sensors[0, 624:1384, 240:1200] = mask[760:][::-1, ::-1]
    sensors[1, 624:1384, 240:1200] = mask[:760]
    return sensors


def operator_cutout(score, margin=14):
    """Return two independent exclusion maps at the 1440 sensor grid."""
    if score.shape != (1520, 960) or score.dtype != np.uint8:
        raise ValueError("Expected a uint8 mask for the paired strip")
    if not 0 <= margin <= 64:
        raise ValueError("Invalid sensor margin")
    hard = (score >= 65).astype(np.uint8)
    # The pole crosses the center of this strip. Keep bystanders detected
    # within it too, but don't let them validate an absent operator.
    torso = hard[300:760, 250:740]
    fallback = torso.sum() < 35000 or hard[620:760, 310:650].sum() < 6500
    if fallback:
        # Recovery for downward-facing frames with severe foreshortening.
        # Only use the full guard when the central silhouette disappears.
        cv2.ellipse(hard, (496, 738), (245, 442), 0, 0, 360, 1, -1)
    # Close holes from the handle and the unobserved strip at the rim.
    cv2.ellipse(hard, (495, 760), (148, 80), 0, 0, 360, 1, -1)
    hard = cv2.morphologyEx(hard, cv2.MORPH_CLOSE, np.ones((19, 19), np.uint8))
    contours = cv2.findContours(hard, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    cv2.drawContours(hard, contours, -1, 1, cv2.FILLED)
    if margin:
        side = 2 * margin + 1
        hard = cv2.dilate(hard, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (side, side)))
    sensors = unpack(hard)
    sensors[:, 1384:, 470:970] = 1
    return sensors, bool(fallback)


def project_keep(exclude, sensor_xy, support, sensor_width=2880):
    """Return a training keep mask using a 2x supersampled lens-local pixel map.

    sensor_xy stores floating point locations in the original square sensor,
    with (0, 0) at the first pixel center. Each target pixel needs four valid
    samples. Unsupported regions and the operator are excluded separately.
    """
    if (exclude.shape != (1440, 1440) or exclude.dtype != np.uint8
            or sensor_width <= 0 or support.ndim != 2 or support.dtype != np.bool_
            or sensor_xy.shape != (*support.shape, 2)
            or any(size % 2 for size in support.shape)):
        raise ValueError("Expected a square sensor mask and a 2x native projection map")
    xy = (np.asarray(sensor_xy, dtype=np.float32) + .5) * (1440 / sensor_width) - .5
    grid = cv2.convertMaps(xy, None, cv2.CV_16SC2, nninterpolation=True)[0]
    cut = cv2.remap(exclude, grid, None, cv2.INTER_NEAREST,
                    borderMode=cv2.BORDER_CONSTANT, borderValue=255)
    valid = support & (cut == 0)
    h, w = support.shape
    return valid.reshape(h // 2, 2, w // 2, 2).all(axis=(1, 3))


PPHUMANSEG_SHA256 = "552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24"


def pp_scores(net, strip):
    """OpenCV Zoo RGB normalization and foreground probability in sensor-strip pixels."""
    blob = cv2.dnn.blobFromImage(strip, 1 / 127.5, (192, 192), (127.5,) * 3,
                                 swapRB=True, crop=False)
    net.setInput(blob)
    masks = net.forward()
    if (masks.shape != (1, 2, 192, 192) or not np.isfinite(masks).all()
            or masks.min() < -1e-5 or masks.max() > 1.00001):
        raise ValueError("Invalid PP-HumanSeg foreground probabilities")
    score = cv2.resize(masks[0, 1], strip.shape[1::-1], interpolation=cv2.INTER_LINEAR)
    return np.rint(score * 255).astype(np.uint8)


def infer_pphumanseg(net, strip):
    # Reduce false positives next to the silhouette. Compare the full strip
    # with its reflection and a tighter crop around the grip.
    score = pp_scores(net, strip)
    detail = pp_scores(net, strip[200:1320, 120:840])
    center = score[200:1320, 120:840]
    center[:] = np.minimum(center, detail)
    return np.minimum(score, pp_scores(net, strip[:, ::-1])[:, ::-1])


@contextmanager
def segmenter(worker, backend):
    if backend == "pphumanseg":
        data = worker.read_bytes()
        if hashlib.sha256(data).hexdigest() != PPHUMANSEG_SHA256:
            raise ValueError("Wrong PP-HumanSeg model, use scripts/fetch-pphumanseg.sh")
        net = cv2.dnn.readNetFromONNX(np.frombuffer(data, np.uint8))
        yield lambda strip: infer_pphumanseg(net, strip)
    elif backend == "vision":
        with subprocess.Popen([str(worker.resolve())], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE) as p:
            yield lambda strip: infer(p, strip)
            p.stdin.close()
            if p.wait():
                raise RuntimeError("Vision process failed")
    else:
        raise ValueError(f"Unknown backend: {backend}")


def pairs(source, frames, hwaccel=None):
    # One selection expression for both streams. Limit decoding to this section.
    def select(seq):
        if len(seq) == 1:
            return f"eq(n\\,{seq[0]})"
        mid = len(seq) // 2
        return "(" + select(seq[:mid]) + "+" + select(seq[mid:]) + ")"
    sel = select(frames)
    if len(frames) > 1 and len(set(np.diff(frames))) == 1:
        sel = f"gte(n\\,{frames[0]})*not(mod(n-{frames[0]}\\,{frames[1]-frames[0]}))"
    graph = ";".join(f"[0:v:{i}]select={sel},scale=1440:1440[{i}out]" for i in (0, 1))
    graph += ";[0out][1out]hstack,scale=in_color_matrix=bt709:out_range=full"
    cmd = ["ffmpeg", "-nostdin", "-v", "error", *(["-hwaccel", hwaccel] if hwaccel else []),
           "-i", str(source), "-filter_complex", graph, "-frames:v", str(len(frames)),
           "-fps_mode", "passthrough", "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as p:
        for n in frames:
            raw = p.stdout.read(1440 * 2880 * 3)
            if len(raw) != 1440 * 2880 * 3:
                raise RuntimeError(f"Missing lens pair at source frame {n}")
            yield n, np.frombuffer(raw, np.uint8).reshape(1440, 2880, 3)
        if p.wait():
            raise RuntimeError("Pair decoder failed")


def run(source, worker, output, frames, progress=None, *, backend="vision"):
    if (not isinstance(frames, list) or not frames or any(type(n) is not int or n < 0 for n in frames)
            or frames != sorted(set(frames))):
        raise ValueError("Expected sorted unique source frames")
    output.mkdir(parents=True, exist_ok=False)
    records = []
    def report(status, detail):
        if progress is None:
            return
        tmp = progress.with_suffix(".tmp")
        tmp.write_text(json.dumps(dict(stage="Operator segmentation", current=len(records),
            total=len(frames), unit="pairs", status=status, detail=detail)))
        tmp.replace(progress)
    cv2.setNumThreads(2)
    report("running", f"Starting {backend}")
    try:
        process(source, worker, output, frames, records, report, backend)
    except Exception as error:
        report("failed", str(error))
        raise
    report("complete", "Sensor masks ready for review")


def process(source, worker, output, frames, records, report, backend):
    with segmenter(worker, backend) as predict:
        accel = "videotoolbox" if backend == "vision" else None
        for n, pair in pairs(source, frames, accel):
            if shutil.disk_usage(output).free < 35 * 2**30 + 50_000_000:
                raise RuntimeError("Disk reserve reached")
            strip = sensor_crops(pair)
            score = predict(strip)
            sensors, fallback = operator_cutout(score)
            for i, cut in enumerate(sensors):
                path = output / f"{n:06d}_cam{i}.png"
                if not cv2.imwrite(str(path), cut * 255, [cv2.IMWRITE_PNG_COMPRESSION, 4]):
                    raise IOError("Cannot save sensor exclusion mask")
            hard = np.vstack([sensors[1, 624:1384, 240:1200],
                              sensors[0, 624:1384, 240:1200][::-1, ::-1]])
            records.append(dict(frame=n, fallback=fallback,
                                excluded=[int(s.sum()) for s in sensors]))
            overlay = strip.copy()
            cv2.drawContours(overlay, cv2.findContours(hard, cv2.RETR_EXTERNAL,
                             cv2.CHAIN_APPROX_SIMPLE)[0], -1, (60, 255, 90), 6)
            tile = cv2.resize(overlay, (144, 228), interpolation=cv2.INTER_AREA)
            cv2.putText(tile, str(n), (3, 18), 0, .52, (255, 255, 255), 1)
            if not cv2.imwrite(str(output / f"qa-{n}.jpg"), tile):
                raise IOError("Cannot save review image")
            report("running", "Paired sensor masks")
    (output / "areas.json").write_text(json.dumps(records, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("worker", type=Path, help="Vision executable or PP-HumanSeg ONNX file")
    parser.add_argument("--backend", choices=["vision", "pphumanseg"], default="vision")
    parser.add_argument("output", type=Path)
    parser.add_argument("--frames", type=Path, required=True, help="JSON array of paired frame indices")
    parser.add_argument("--progress", type=Path, help="Optional path for atomic job status")
    args = parser.parse_args()
    run(args.source, args.worker, args.output, json.loads(args.frames.read_text()), args.progress, backend=args.backend)
