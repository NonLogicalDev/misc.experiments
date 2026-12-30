# Learned audio analysis

Sample Space runs this local sidecar after scanning to compute 512-dimensional CLAP audio vectors and a UMAP map. It can reuse saved vectors when their source file and analysis version match. The app displays progress and errors and can cancel the job. No audio is sent to a service: inference loads the model from local files. Installing dependencies and downloading the model require network access.

CLAP is a semantic audio representation, not a proven best representation for every sample. Compare its results with measured descriptors and listening. Short one-shots, long loops and stereo details can need different approaches. UMAP approximates neighborhoods but does not preserve every distance or give its axes a fixed meaning; rebuilding can move points. The app compares full vectors for **Find similar sounds**. This pipeline does not identify songs or compute acoustic fingerprints.

## Setup

Install [uv](https://docs.astral.sh/uv/), Python 3.10–3.12 and FFmpeg. The app can use uv to prepare the environment on its first analysis. From this directory, you can also prepare it explicitly:

```sh
uv sync --locked --no-install-project
uv run huggingface-cli download laion/larger_clap_music_and_speech --local-dir ./models/larger_clap_music_and_speech
```

The Python packages and model require substantial disk space and RAM. Model weights are not included in the repository. Keep the model download revision for reproducibility. The [model card](https://huggingface.co/laion/larger_clap_music_and_speech) lists Apache-2.0; review its terms and dependency licenses before redistribution. The upstream [CLAP project](https://github.com/LAION-AI/CLAP) documents the model.

The app looks for the analysis directory in its working directory, app resources and the configured project location. Set `SAMPLE_SPACE_ANALYSIS_DIR` to this directory if it cannot find it. Set `SAMPLE_SPACE_MODEL_DIR` to a local model directory to override the default `models/larger_clap_music_and_speech` path. Both variables must be present in the app's environment at launch. Missing dependencies or model files appear as analysis errors; the baseline map remains available.

A local smoke test on copied Vinyl Drums samples produced normalized 512-dimensional vectors and finite UMAP coordinates. A separate test included a generated M4A file. These tests show that inference runs, not that the resulting neighborhoods match a listener's judgment. The first UMAP run can take over a minute while Numba compiles.

## Preprocessing and limits

Audio is mixed to mono and resampled to 48 kHz. Each file is split into nonoverlapping 10-second windows; the final window is zero-padded. Window vectors are normalized, averaged with equal weight and normalized again. This loses stereo placement and temporal ordering, and padding may affect short sounds. Local `libsndfile` and FFmpeg decode audio; decoded data and resampling are limited to prevent excessive memory use. Unreadable, oversized and unsupported files are reported. Inference uses the CPU and can be slow.

UMAP coordinates need at least three successful files. Failed files are reported rather than assigned invented coordinates. The seeded projection is reproducible only within compatible dependency and runtime versions. The output records model and preprocessing provenance. A model revision can be unavailable for a manually copied model directory.

## Run the sidecar directly

The app handles this step automatically. For debugging, create a JSON file with unique IDs and absolute paths. An optional lowercase SHA-256 `fingerprint` verifies the entire input file; it is integrity metadata, not an acoustic fingerprint.

```json
{"samples":[{"id":"kick-1","path":"/absolute/path/kick.wav"},{"id":"snare-1","path":"/absolute/path/snare.wav"}]}
```

```sh
uv run python -m sample_space_analysis --input input.json --output output.json --model ./models/larger_clap_music_and_speech
```

Successful output includes provenance, normalized vectors, window counts and coordinates; errors identify failed files. A pipeline or projection failure exits nonzero without replacing the output. Run the sidecar contract tests with:

```sh
uv run python -m unittest discover -s tests
```
