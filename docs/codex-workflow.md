# Codex workflow

This runbook describes the decisions Codex must preserve. The repository skill
contains the concise version used during normal work.

## 1. Preflight

Run `npm run doctor`. The `localSeeThrough` check reports whether the pinned
See-through repository under `.still2rig-psd/see-through` and the venv at
`.still2rig-psd/see-venv` are present and on the pinned revision. The user or an
approved setup command must resolve any missing prerequisite.

## 2. Prepare an immutable job

`still2rig-psd prepare` validates the image signature and size, copies it to the
ignored job directory, hashes it, and records the pinned inference configuration
with `inference.backend` defaulting to `local`.

## 3. Run inference locally

`still2rig-psd run JOB --backend local` verifies the job input hash and the local
See-through environment, then runs the pinned See-through revision with the
configured resolution, depth resolution, steps, seed, and split options. The run
can take several tens of minutes at 1280px and uses most of an NVIDIA GPU with
16 GB VRAM. The worker writes `raw/imported/layerdiff_output/` plus a
`run-manifest.json` that repeats the input hash and hashes every result artifact.

Inference stops and reports instead of improvising when the input hash changes,
the GPU is unavailable, the See-through revision does not match, or the run
completes without a PSD output.

## 4. Finalize

`still2rig-psd finalize` locates the semantic See-through layer directory, removes
small disconnected alpha noise, drops tiny optional false positives, merges
provided full-canvas expression assets, assembles a back-to-front PSD, reads it
back, and writes QA reports. Finalizing twice is refused so an existing result
and its provenance are not silently overwritten.

`finalize` (and `repair`) can also consume an existing PSD or a directory of
full-canvas PNG layers as the layer source with `--from-psd FILE` and
`--from-layers DIR`. All sources are normalized into the same layer set
(`processed/layers/` + `layers.json`) before cleaning and PSD assembly, so the
four paths (local See-through, existing PSD, PNG layer directory, and manual
layer overrides) share one pipeline. PSD input requires psd-tools and is run
with the project venv python.

For a finalized job that needs corrected expressions or replacement images for
existing layers, use `still2rig-psd repair`. Repair reuses the verified local
result, backs up the current PSD and reports under `.still2rig-psd/jobs/<job>/repairs/`,
builds and validates replacement artifacts in isolation, and updates the current
PSD only after the repaired build passes structural QA.

The default layer order is documented in `docs/quality-gates.md`. An override
can replace an existing layer image, but it cannot split one arm into separate
back and front depth pieces. A pose that crosses a hand over the torso requires
new source pieces and an extended layer contract instead of an order-only fix.

## 5. Preview

Run `npm run preview` from the project root. The local WebUI binds to
`127.0.0.1`, lists finalized PSD files from ignored job output directories, and
opens the newest result. It does not launch or control a browser. The user can
open the printed URL, switch generated results, or load a separate local PSD.

## Stop conditions

Stop and report instead of improvising when:

- the input SHA-256 changes;
- the local See-through environment is not ready or the revision mismatches;
- See-through completes without a PSD output;
- returned artifact hashes do not match the run manifest;
- required base layers are missing;
- expression registration fails; or
- the user requests a production-ready motion claim without renderer captures.
