# Security, privacy, and consent

## Local data

`.still2rig-psd/` is ignored and contains every source image, the See-through
checkout, model weights, generated layers, PSD, report, screenshot, and video.
Do not move these artifacts into tracked folders unless the rights holder
explicitly intends to publish them.

Generated See-through results are treated as untrusted input. `run` verifies the
job input hash before starting, and finalize checks the run manifest before
assembling the PSD; mismatched artifacts stop the pipeline.

The built-in PSD preview binds to `127.0.0.1`. Its local API lists no absolute
paths and serves only regular `.psd` files discovered beneath ignored job
output directories. It does not follow output-directory symlinks or expose
arbitrary filesystem paths. PSDs selected with the file picker or drag-and-drop
remain in the browser.

## Local execution

Inference runs entirely on this machine through the pinned See-through checkout.
The source image is copied into the ignored job directory and never sent to a
remote runtime. Model weights and the venv live under `.still2rig-psd/`.

## External code and weights

The worker checks out an exact See-through commit and records it. Python and
model dependencies still come from third-party package and model registries;
users should review upstream licenses, model cards, and supply-chain risk before
commercial or sensitive use.

## Before public release

Run a full secret and privacy scan, inspect job outputs, binary assets,
Git history, ignore rules, dependency manifests, and documentation. Do not place
the audit report inside the repository being audited.
