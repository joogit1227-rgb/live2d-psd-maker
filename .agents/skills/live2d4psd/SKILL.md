---
name: live2d4psd
description: Convert a user-provided static anime character image into a verified rig-ready PSD by running the pinned See-through revision locally on the user's GPU and coordinating the Live2D4PSD job CLI. Use for Live2D4PSD conversion, repair, or QA requests; do not use for unrelated PSD editing or general browser automation.
---

# Live2D4PSD

Use the project CLI as the source of truth for job state and raw See-through
results. Run commands from the repository root.

## Preflight and job creation

1. Run `npm run doctor`. Resolve missing local prerequisites without modifying
   global Codex configuration. Installing software still requires normal user
   approval. Confirm `localSeeThrough.ok` is true (pinned repository under
   `.still2rig-psd/see-through` and venv at `.still2rig-psd/see-venv`).
2. Run `npm run live2d4psd -- prepare <image> [--name <job>]`.
3. Confirm the copied input hash in `.still2rig-psd/jobs/<job>/job.json` before
   starting the local run.

## Run inference locally

Run:

```bash
npm run live2d4psd -- run <job> --backend local
```

This is a long GPU task (several tens of minutes at 1280px on a 16 GB GPU).
Announce it before starting. The run verifies the input hash and the pinned
revision, executes See-through, and writes `raw/imported/layerdiff_output/`
plus `run-manifest.json`. Stop on input-hash mismatch, revision mismatch, a
Python exception, or a missing output PSD; do not improvise around these.

## Finalize

```bash
npm run live2d4psd -- finalize <job>
```

If the user supplies a full-canvas, registered mouth part named `mouth.png` —
for example when See-through produced an empty `mouth.png` — pass its directory
as `--expressions <dir>`. Never describe an auto-filled or copied mouth as real
lip-sync or blink art.

For mouth repair, use the user-supplied registered mouth part. Do not fill the
component interior or carry a skin-colored rectangle into the layer. A derived
opposite mouth state is preview art, not trustworthy production art. Confirm
`productionReady=true` (structural QA, including required-layer empty detection)
in the QA report before reporting the repair.

## Publish the adopted final assets

`npm run live2d4psd -- publish-final` copies the verified 45-layer character PSD
and the five adopted mouth parts into `assets/final/` and records their source
paths and SHA-256 hashes in `assets/final/manifest.json`. It never edits the
working files. The mouth parts come from `selection.json`, the line-repaired
PNGs, the mouth adjustment output, and the `Mouth_Open` layer of the finished
PSD. Republish only when the working evidence changes, and report the published
paths with the manifest hash. `assets/final/` is ignored by Git except
`manifest.json`.

## Completion report

Report the job id, input SHA-256, pinned See-through revision, PSD path and
SHA-256, contact sheet, structural QA result, and any remaining renderer QA. A
structurally valid PSD is not automatically a Live2D- or renderer-ready rig.

Tell the user that `npm run preview` starts the built-in local PSD preview. It
lists finalized outputs and opens the newest PSD without exposing internal job
details in the UI. Do not launch a browser automatically.

For failure modes and the exact trust model, read
`../../../docs/codex-workflow.md` and `../../../docs/security.md` only when they
are relevant.
