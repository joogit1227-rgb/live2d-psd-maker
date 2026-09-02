---
name: still2rig-psd
description: Convert a user-provided static anime character image into a verified rig-ready PSD by running the pinned See-through revision locally on the user's GPU and coordinating the Still2Rig PSD job CLI. Use for Still2Rig PSD conversion, repair, or QA requests; do not use for unrelated PSD editing or general browser automation.
---

# Still2Rig PSD

Use the project CLI as the source of truth for job state and raw See-through
results. Run commands from the repository root.

## Preflight and job creation

1. Run `npm run doctor`. Resolve missing local prerequisites without modifying
   global Codex configuration. Installing software still requires normal user
   approval. Confirm `localSeeThrough.ok` is true (pinned repository under
   `.still2rig-psd/see-through` and venv at `.still2rig-psd/see-venv`).
2. Run `npm run still2rig-psd -- prepare <image> [--name <job>]`.
3. Confirm the copied input hash in `.still2rig-psd/jobs/<job>/job.json` before
   starting the local run.

## Run inference locally

Run:

```bash
npm run still2rig-psd -- run <job> --backend local
```

This is a long GPU task (several tens of minutes at 1280px on a 16 GB GPU).
Announce it before starting. The run verifies the input hash and the pinned
revision, executes See-through, and writes `raw/imported/layerdiff_output/`
plus `run-manifest.json`. Stop on input-hash mismatch, revision mismatch, a
Python exception, or a missing output PSD; do not improvise around these.

## Finalize

```bash
npm run still2rig-psd -- finalize <job>
```

If the user provides full-canvas, registered expression files named
`mouth_open.png`, `mouth_close.png`, or `eye_close.png`, pass their directory as
`--expressions <dir>`. Use `--preview-placeholders` only when the user wants a
non-production preview. Never describe copied or missing expressions as real
lip-sync or blink art.

For mouth repair, prefer extracting the closed-mouth ink from the registered
original artwork. Do not fill the component interior or carry a skin-colored
rectangle into an expression layer. A derived opposite mouth state is preview
art, not trustworthy production art. Render both mouth states at full-canvas
scale and as a face crop, then require `expressionArtwork=true` and
`mouthWithinTolerance=true` in the QA report before reporting the repair.

## Completion report

Report the job id, input SHA-256, pinned See-through revision, PSD path and
SHA-256, contact sheet, structural QA result, expression readiness, and any
remaining motion-renderer QA. A structurally valid PSD is not automatically a
Live2D- or renderer-ready rig.

Tell the user that `npm run preview` starts the built-in local PSD preview. It
lists finalized outputs and opens the newest PSD without exposing internal job
details in the UI. Do not launch a browser automatically.

For failure modes and the exact trust model, read
`../../../docs/codex-workflow.md` and `../../../docs/security.md` only when they
are relevant.
