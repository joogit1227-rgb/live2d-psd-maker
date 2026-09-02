# Still2Rig PSD

Turn one static anime character image into a structured, QA-checked PSD with
Codex, a local See-through GPU run, and a built-in motion preview.

[日本語版](README.ja.md)

![Still2Rig PSD WebUI showing a layered character and motion controls](docs/assets/still2rig-psd-webui-preview.webp)

Load a generated PSD in the built-in WebUI to check eye and mouth states,
automatic blinking, hair and full-body motion, positioning, and zoom.

Still2Rig PSD is designed to be used from Codex. Attach an image, ask Codex to
convert it, and Codex prepares the job, runs the pinned See-through revision
locally on your GPU, verifies the returned layers and hashes, assembles the PSD,
and reports the result. You remain in control of the local See-through
environment and of providing real expression artwork when the source image does
not contain it.

> **Status: v0.1 alpha.** A single neutral image cannot reliably provide real
> closed-eye and alternate-mouth artwork. Still2Rig PSD reports missing
> expression art instead of presenting a placeholder as production-ready.

## What it uses

- [See-through](https://github.com/shitagaki-lab/see-through) for semantic
  single-image layer decomposition, checked out at a pinned revision and run
  locally on your GPU
- Local tools for hash verification, layer cleanup, deterministic PSD assembly,
  and structural QA
- A built-in WebUI for blink, mouth, body, hair, drag, and zoom previews

## Quick start

### 1. Install the requirements

- Codex CLI, IDE extension, or desktop app
- Node.js 20.19 or newer
- Python 3.12 (the project uses a dedicated venv with torch + CUDA 12.8)
- An NVIDIA GPU with at least 16 GB VRAM (a 1280px run peaks near the limit)

From the project root:

```bash
npm install
python3 -m pip install -r requirements-local.txt
npm run doctor
```

See `実装フェーズ.md` (フェーズ1) for the full local See-through environment
setup: the pinned repository lives under `.still2rig-psd/see-through` and the
venv under `.still2rig-psd/see-venv`. `doctor` reports whether both are ready.

### 2. Start Codex in this project

Open the project root in Codex. The local backend needs no MCP server or
external bridge; inference runs entirely on this machine.

### 3. Attach an image and ask Codex

Attach a PNG, JPEG, or WebP anime character image, or provide its local path,
then use a request such as:

```text
Use $still2rig-psd to convert this static anime character image into a verified
layered PSD with the local See-through run, then run QA and tell me how to open
the preview.
```

Codex then:

1. Copies the image into the Git-ignored work area and records its SHA-256 hash.
2. Runs the pinned See-through revision locally on your GPU (several tens of
   minutes at 1280px).
3. Verifies the returned layers and hashes, cleans the layers, assembles the
   PSD, and runs structural QA.
4. Reports the PSD path, QA result, and any expression or motion work still
   required.

### 4. Preview the PSD

Start the built-in local preview:

```bash
npm run preview
```

Open the printed local URL. The WebUI lists generated PSDs from
`.still2rig-psd/jobs/*/output/`, selects the newest result, and also accepts a
local PSD through file selection or drag-and-drop.

## Automation and consent boundaries

| Codex handles | You control |
| --- | --- |
| Preparing the local job and running the pinned See-through revision | Choosing when to run long GPU inference and whether to lower resolution or enable group offload |
| Verifying the returned layers and hashes | Providing real expression artwork when the source image does not contain it |
| Cleaning layers, assembling the PSD, and running QA | Reviewing the QA report and deciding whether to repair or iterate |
| Reporting the output and preview command | Managing the local See-through environment and model downloads |

## Output structure

Every run is stored under the Git-ignored `.still2rig-psd/jobs/<name>/`
directory:

```text
.still2rig-psd/jobs/<name>/
  input/                 copied source image
  raw/imported/          verified See-through result (layerdiff_output + run-manifest.json)
  processed/layers/      cleaned full-canvas layers
  output/<name>.psd      assembled PSD
  reports/               contact sheet and QA reports
  job.json               hashes, settings, and provenance
```

Input art, generated PSDs, logs, screenshots, videos, model weights, and the
See-through checkout and venv under `.still2rig-psd/` are ignored by Git by
default.

## Quality checks and limitations

The current CLI automatically reports the first two cumulative levels below.
The third level is used only when a separately implemented renderer adapter has
recorded and evaluated the required motion evidence.

| Level | Meaning |
| --- | --- |
| **Structure checked** | The PSD was written in the configured order and structural QA passed its required layers and critical front/back relationships. Hashes are verified separately by the workflow. |
| **Mouth/closed-eye files checked** | `mouth_open` and `eye_close` are present, are not built-in placeholders, and passed registration and numeric mouth checks. Visual review is still required. |
| **Motion checked by an adapter** | Captures from the target renderer passed the declared motion checks. No capture adapter is bundled yet. |

The default back-to-front order is `back hair` → lower-body clothing → arms →
upper-body clothing → neck → ears → face → eyes, brows, nose, and mouth →
`front hair` → headwear. Keeping
side-positioned arms behind clothing prevents shoulder edges from crossing the
shirt. A hand crossing in front of the shirt needs separate back and front
artwork; one arm layer cannot represent both depths.

If the source does not show an open mouth or closed eyes, those states cannot be
determined reliably. `--preview-placeholders` is only for exercising the
controls and is not treated as real expression art.

See [Understanding the generated PSD](docs/quality-gates.md) for the exact layer
contract, required expression files, and what each reported level proves.
Still2Rig PSD does not claim one-click Live2D production readiness.

## Direct CLI

The repository skill normally runs these commands for you. They are also
available for debugging or manual operation:

```bash
npm run still2rig-psd -- prepare ./character.png --name demo
npm run still2rig-psd -- run demo --backend local
npm run still2rig-psd -- status demo
npm run still2rig-psd -- finalize demo --expressions /path/to/expression-layers
npm run still2rig-psd -- repair demo --expressions /path/to/repaired-expression-layers
```

Instead of running See-through, `finalize` and `repair` can consume an existing
PSD or a directory of full-canvas PNG layers as the layer source:

```bash
npm run still2rig-psd -- finalize demo --from-psd /path/to/existing.psd
npm run still2rig-psd -- finalize demo --from-layers /path/to/layer-pngs
```

These share the same normalized layer set (`processed/layers/` + `layers.json`)
as the See-through path, so a manually prepared layer directory flows through
the same cleaning, PSD assembly, and QA. `--from-psd` reads each visible PSD
layer into a full-canvas RGBA PNG using the project venv.

`finalize` / `repair` assemble the PSD against a layer contract. The default
contract is Live2D (`configs/layer-contract.json`), which names layers like
`BackHair` / `EyeWhiteL` / `Mouth` and does not require separate expression
layers. Pass `--contract anime25` for Anime2.5 compatibility
(`configs/layer-map.json`), which requires expression layers (`mouth_open`,
`eye_close`) for production. The Anime2.5 contract is kept for comparison and
backward compatibility while the Live2D pipeline stabilizes.

Single layers can be offered as left/right split candidates without destroying
the original:

```bash
npm run still2rig-psd -- split-lr demo --layer handwear.png        # candidate
npm run still2rig-psd -- split-lr demo --layer handwear.png --adopt # adopt
npm run still2rig-psd -- split-lr demo --layer handwear.png --reject # cancel
```

The original layer is kept. Candidates live under `processed/layer-splits/`;
`--adopt` copies `-l` / `-r` into `processed/layers/` (where the Live2D contract
picks them up), and `--reject` removes both the candidates and any adopted
copies.

`repair` reuses the verified local result without rerunning See-through. It backs
up the current PSD and reports under the ignored job directory, rebuilds in an
isolated repair directory, runs structural QA, and replaces the previewed PSD
only after the repaired build succeeds.

## Security and privacy

- The pinned See-through checkout, model weights, and generated layers stay
  under the ignored `.still2rig-psd/` directory on this machine.
- The built-in preview listens on `127.0.0.1` and serves only known generated
  PSD files from the ignored output directories.
- Generated results are treated as untrusted input and checked for size and
  hash consistency before PSD assembly.
- Do not publish source art or generated assets unless you have the necessary
  rights.

See [Security, privacy, and consent](docs/security.md) for the full trust model.

## Licensing

Still2Rig PSD is MIT licensed. See-through is a separate Apache-2.0 project run
locally at a pinned revision. The preview redistributes the MIT-licensed
Anime2.5DRig `rigger.js` runtime with its license text. Model weights downloaded
by upstream tools may have additional terms.

See [NOTICE.md](NOTICE.md) for third-party notices.

## Documentation

- [Codex workflow](docs/codex-workflow.md)
- [Architecture and provenance](docs/architecture.md)
- [Understanding the generated PSD](docs/quality-gates.md)
- [Security, privacy, and consent](docs/security.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Built-in PSD preview](webui/README.md)
