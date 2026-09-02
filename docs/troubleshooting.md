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

## The report says more expression work is needed

The JSON field is `productionReady`, but it means that the mouth and closed-eye
files passed the available automated presence, registration, and numeric mouth
checks. It does not prove that the drawings are natural, and it does not mean
that a finished rig has passed motion review.
See `docs/quality-gates.md` for the three user-facing result levels.

The most common reason for a false value is missing real `mouth_open.png` or
`eye_close.png`. Supply aligned full-canvas expression layers and run
`still2rig-psd repair <job> --expressions <dir>`. Do not relabel a placeholder as
real expression art. The previous PSD and reports remain under the ignored
repair history for recovery.

If a mouth appears as a pale capsule or a floating face-colored patch, do not
mask and fill the existing mouth component. Extract only the original registered
mouth ink, remove its skin matte, and render the closed/open states separately.
The QA report must pass the compact-mouth, closed-line, and bright-fill checks.
