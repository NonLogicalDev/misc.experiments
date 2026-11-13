"""Local CLAP audio embeddings and a UMAP visualization, as a JSON sidecar."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

SAMPLE_RATE = 48000
WINDOW_SECONDS = 10
SEED = 42


def load_request(path):
    with open(path, encoding="utf-8") as handle:
        request = json.load(handle)
    if not isinstance(request, dict) or not isinstance(request.get("samples"), list):
        raise ValueError("input must be an object containing a samples array")
    seen = set()
    for item in request["samples"]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            raise ValueError("each sample needs a nonempty string id")
        if item["id"] in seen:
            raise ValueError("sample ids must be unique")
        seen.add(item["id"])
        if not isinstance(item.get("path"), str) or not os.path.isabs(item["path"]):
            raise ValueError("each sample needs an absolute path")
        fingerprint = item.get("fingerprint")
        if fingerprint is not None and (not isinstance(fingerprint, str) or len(fingerprint) != 64 or any(c not in "0123456789abcdef" for c in fingerprint)):
            raise ValueError("fingerprint must be a lowercase SHA-256 hex digest")
    return request["samples"]


def local_revision(model_dir):
    metadata = model_dir / ".cache" / "huggingface" / "download" / "config.json.metadata"
    try:
        revision = metadata.read_text(encoding="utf-8").splitlines()[0]
        if len(revision) == 40 and all(c in "0123456789abcdef" for c in revision):
            return revision
    except (OSError, IndexError):
        pass
    return None


def verify_fingerprint(path, expected):
    if expected is None:
        return
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError("file SHA-256 does not match fingerprint")


def embed_file(path, processor, model, np, torch, librosa, sf):
    audio, sr = sf.read(path, dtype="float32", always_2d=True)
    if not audio.shape[0] or not np.isfinite(audio).all():
        raise ValueError("empty audio or non-finite samples")
    audio = audio.mean(axis=1)
    if sr != SAMPLE_RATE:
        audio = librosa.resample(audio, orig_sr=sr, target_sr=SAMPLE_RATE)
    window = SAMPLE_RATE * WINDOW_SECONDS
    vectors = []
    for start in range(0, len(audio), window):
        chunk = audio[start:start + window]
        # Explicitly zero-pad short clips so feature extraction does not use random crops or repeats.
        chunk = np.pad(chunk, (0, window - len(chunk)))
        inputs = processor(audios=chunk, sampling_rate=SAMPLE_RATE, return_tensors="pt")
        with torch.inference_mode():
            vector = model.get_audio_features(**inputs)
        # Some Transformers releases wrap projected features in a model output.
        if not torch.is_tensor(vector):
            vector = vector.audio_embeds if hasattr(vector, "audio_embeds") else vector.pooler_output
        vector = vector.detach().cpu().numpy().reshape(-1)
        norm = np.linalg.norm(vector)
        if not np.isfinite(norm) or norm == 0:
            raise ValueError("model returned an invalid embedding")
        vectors.append(vector / norm)
    result = np.mean(vectors, axis=0)
    norm = np.linalg.norm(result)
    if not np.isfinite(norm) or norm == 0:
        raise ValueError("invalid pooled embedding")
    return (result / norm).tolist(), len(vectors)


def project(vectors, np, umap):
    n = len(vectors)
    if n < 3:
        # There is no meaningful UMAP neighborhood with fewer than three points.
        return None
    data = np.asarray(vectors, dtype=np.float32)
    if not np.isfinite(data).all():
        raise ValueError("non-finite embeddings")
    reducer = umap.UMAP(n_components=2, n_neighbors=min(15, n - 1), metric="cosine", random_state=SEED, init="random")
    points = reducer.fit_transform(data)
    if not np.isfinite(points).all():
        raise ValueError("UMAP produced non-finite coordinates")
    return points.tolist()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="JSON manifest of sample ids and absolute paths")
    parser.add_argument("--output", required=True, help="output JSON path")
    parser.add_argument("--model", required=True, help="local downloaded Hugging Face model directory")
    args = parser.parse_args(argv)
    try:
        samples = load_request(args.input)
        model_dir = Path(args.model).resolve()
        if not model_dir.is_dir():
            raise ValueError("--model must be a local model directory")
        import numpy as np
        import librosa
        import soundfile as sf
        import torch
        import transformers
        import umap
        from transformers import ClapModel, ClapProcessor
        np.random.seed(SEED)
        torch.manual_seed(SEED)
        processor = ClapProcessor.from_pretrained(str(model_dir), local_files_only=True)
        model = ClapModel.from_pretrained(str(model_dir), local_files_only=True).eval()
        output = {"schema_version": 1, "provenance": {
            "model_path": str(model_dir), "model_revision": local_revision(model_dir) or getattr(model.config, "_commit_hash", None),
            "model_type": "CLAP", "transformers_version": transformers.__version__,
            "torch_version": torch.__version__, "umap_version": umap.__version__,
            "sample_rate_hz": SAMPLE_RATE, "channels": "mean mono", "window_seconds": WINDOW_SECONDS,
            "window_policy": "non-overlapping, zero-pad final window, mean of unit vectors then normalize",
            "projection": "UMAP cosine; random initialization; absent for fewer than 3 samples",
            "n_neighbors": min(15, len(samples) - 1) if len(samples) >= 3 else None, "seed": SEED,
        }, "samples": [], "errors": []}
        for item in samples:
            try:
                verify_fingerprint(item["path"], item.get("fingerprint"))
                vector, windows = embed_file(item["path"], processor, model, np, torch, librosa, sf)
                result = {"id": item["id"], "embedding": vector, "windows": windows, "x": None, "y": None}
                if "fingerprint" in item:
                    result["fingerprint"] = item["fingerprint"]
                output["samples"].append(result)
            except (OSError, ValueError, RuntimeError) as exc:
                output["errors"].append({"id": item["id"], "error": str(exc)})
        n = len(output["samples"])
        output["provenance"]["n_neighbors"] = min(15, n - 1) if n >= 3 else None
        coords = project([item["embedding"] for item in output["samples"]], np, umap)
        if coords is not None:
            for item, (x, y) in zip(output["samples"], coords):
                item["x"], item["y"] = x, y
        # Write complete JSON only after the entire run succeeds.
        target = Path(args.output)
        temp = target.with_name(target.name + ".tmp")
        try:
            with temp.open("w", encoding="utf-8") as handle:
                json.dump(output, handle, allow_nan=False, separators=(",", ":"))
            os.replace(temp, target)
        finally:
            if temp.exists():
                temp.unlink()
        return 0
    except (ImportError, OSError, ValueError, RuntimeError) as exc:
        print(f"analysis failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
