# Troubleshooting

## `doctor` reports the local See-through environment is not ready

Run `npm run doctor -- --json`. If `localSeeThrough.ok` is false, check whether
the pinned See-through repository exists under `.still2rig-psd/see-through` and
the venv at `.still2rig-psd/see-venv`. The repository must be checked out at the
exact revision recorded in `configs/default.json` (`seeThrough.revision`). See
`実装フェーズ.md` (フェーズ1) for the full setup steps. Do not change
`~/.codex/config.toml`; the local backend needs no MCP server.

## Inference fails with an input hash mismatch

`run` verifies the job input SHA-256 before starting. If the copied input under
`.still2rig-psd/jobs/<job>/input/` was modified, prepare a fresh job instead of
tampering with the hash.

## Inference is slow or uses almost all VRAM

At 1280px the run peaks near 16 GB of VRAM and can take several tens of minutes.
Lower the resolution (for example `resolution: 1024` in `configs/default.json`)
or enable `groupOffload: true` to trade speed for memory.

## See-through finished without a PSD output

The pipeline stops if `run` completes without any `.psd` under
`raw/imported/layerdiff_output/`. Check the `local-gpu-run.log` and
`local-gpu-run-err.log` style logs under `.still2rig-psd/` for the actual Python
exception before retrying.

## productionReady is false because a required layer is empty

The JSON field is `productionReady`; it means structural QA passed (required
layers present with visible pixels, unique names, safe front/back order, and no
empty required layers). It does not mean a finished rig has passed motion review.
See `docs/quality-gates.md`.

The most common cause is an empty `mouth.png` (See-through could not separate
the mouth). Supply an aligned full-canvas mouth part and run
`still2rig-psd repair <job> --expressions <dir-with-mouth.png>`. The tool never
auto-fills a mouth. The previous PSD and reports remain under the ignored repair
history for recovery.

If a mouth appears as a pale capsule or a floating face-colored patch, extract
only the original mouth ink without its skin matte.
