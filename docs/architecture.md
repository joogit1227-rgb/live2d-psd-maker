# Architecture and provenance

Still2Rig PSD separates trust and compute into three boundaries.

1. **Local job data**: stores the original image copy, job manifest, raw
   See-through result, PSD, and QA under the ignored `.still2rig-psd/`
   directory.
2. **Local See-through execution**: a pinned See-through checkout under
   `.still2rig-psd/see-through` runs on the local GPU with a dedicated venv at
   `.still2rig-psd/see-venv`. The source image never leaves this machine.
3. **Local PSD preview**: binds to `127.0.0.1`, lists only generated PSD files
   from ignored job output directories, and renders a selected PSD in WebGL.
   A layer editor reads contract layers from `processed/layers.json` and writes
   `processed/layer-edits.json` (visibility and order) through a job-scoped,
   localhost-only API; a rebuild endpoint calls the same `buildPsd` as the CLI.

The repository does not vendor See-through or model weights. The default
revision and inference parameters live in `configs/default.json`. The local
worker writes a `run-manifest.json` that records the input hash and hashes each
result artifact so alternate decomposition engines can produce the same result
layout.

## Provenance chain

The local job records the source image SHA-256. The `run` command verifies the
same hash before starting, and the run manifest repeats it and hashes each
result artifact. For `--from-psd` / `--from-layers` inputs, finalize records the
source path and normalizes every layer through `inspect_layers.py` before
assembling. The PSD builder records the output SHA-256 and reads the written
PSD back to verify canvas size and layer order.

Paths stored in committed templates are relative. Per-machine absolute paths
may appear only in ignored runtime state or terminal output.

## Extension points

- Alternate decomposition engines can produce the same `run-manifest.json`
  layout under `raw/imported/layerdiff_output/`, or feed the normalized layer
  set directly via `--from-layers` / `--from-psd`.
- Existing PSD files and full-canvas PNG layer directories can be imported as
  layer sources without See-through.
- Two layer contracts are supported. The default is `configs/layer-contract.json`
  (Live2D naming); `configs/layer-map.json` (Anime2.5 compatibility, requires
  expression layers) is kept for comparison via `--contract anime25`.
  `buildPsd` / `runQa` / `self-test` are contract-driven.
- `split-lr` offers left/right split candidates while keeping the original
  layer; `--adopt` / `--reject` confirm or cancel a candidate.
- Expression generators can provide full-canvas `mouth_open.png`,
  `mouth_close.png`, and `eye_close.png` without changing PSD assembly.
- Renderer adapters can implement `configs/motion-qa-contract.json` and append
  their evidence to a job report.
- The built-in `webui/` can add renderer-specific capture adapters without
  changing PSD assembly or exposing the rest of the job workspace.
