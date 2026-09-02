# Still2Rig PSD agent guide

## Read first

Before doing any work, read these to understand the current state and next steps:

- `docs/handoff.md` - current development state, completed features, and NEXT ACTION
- `docs/live2d-local-roadmap.md` - Live2D PSD local pipeline roadmap (all phases complete)
- `docs/desktop-app-roadmap.md` - Tauri desktop app roadmap (planned)

Do not copy the plan bodies into this file; refer to the docs directly.

Treat this folder as a future public repository.

## Operating rules

- Use `npm run still2rig-psd -- ...` for job creation, local See-through runs,
  PSD assembly, and QA. Do not replace manifest-backed steps with scratch
  scripts.
- Keep source images, See-through results, PSDs, contact sheets, logs, and
  generated runs under the ignored `.still2rig-psd/` directory.
- Never add API keys, cookies, personal images, chat transcripts, local absolute
  paths, or model weights to tracked files.
- Do not run `git init`, commit, push, publish a package, or create a release
  unless the user explicitly asks for that separate action.

## Local See-through execution

- Use the repository skill at `.agents/skills/still2rig-psd/SKILL.md`.
- Inference runs entirely on this machine through the pinned See-through
  checkout under `.still2rig-psd/see-through` with the venv at
  `.still2rig-psd/see-venv`. Verify the pinned revision before each run.
- `run JOB --backend local` is a long GPU task (several tens of minutes at
  1280px). Announce it before starting and let it finish; stop and report on
  input-hash mismatch, environment problems, or a missing output PSD.
- Do not lower the quality claims when tuning resolution or group offload;
  report what the QA report actually shows.

## Quality claims

- See-through separates visible and inferred layers; it does not create a
  trustworthy blink or opposite mouth state from a neutral image.
- Missing or placeholder expression layers must keep `productionReady=false`.
- Body layers must remain behind neck and face in back-to-front PSD order.
- Do not claim paper-slip, seam, or hair-motion quality without a renderer
  adapter that records and evaluates the captures in
  `configs/motion-qa-contract.json`.

## Local PSD preview

- Use `npm run preview` to inspect finalized PSDs. The built-in WebUI lists
  files under the ignored `.still2rig-psd/jobs/*/output/` directories.
- Do not copy private PSDs or generated screenshots into `webui/`.

## User-facing language

- Write UI labels, status messages, and help text for people using the tool for
  the first time. Prefer plain, natural Japanese whose meaning is clear without
  prior technical knowledge.
- Avoid exposing implementation terms such as `job`, `WebGL`, `parameter`,
  `runtime`, `manifest`, or internal QA names in the UI. If a technical term is
  unavoidable, explain it in plain language at the point where it appears.
- Name controls by what the user can do or what will change, rather than by the
  underlying implementation. For example, prefer 「細かい設定」 over
  「上級パラメーター」 and 「最初の値に戻す」 over 「既定値へ戻す」.
- When changing visible wording, review nearby labels for the same problem and
  verify the rendered screen before reporting completion.

