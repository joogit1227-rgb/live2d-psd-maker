# Understanding the generated PSD

[日本語版](quality-gates.ja.md)

The CLI reports one cumulative quality level: **structure checked**. There is no
bundled renderer or motion adapter, so no deformation or motion claim is made.
These levels answer different questions and must not be shortened to a single
"complete" claim.

| Reported level | What was verified | What was not verified |
| --- | --- | --- |
| **Structure checked** | The builder wrote the configured Live2D order (`configs/layer-contract.json`) and read it back, and structural QA passed required layers, visible pixels, critical front/back relationships, and required-layer missing/empty detection. This corresponds to `structuralPass=true` / `productionReady=true`. Hashes are verified separately by the workflow. | Deformation quality, blinking, mouth switching, and motion quality. A structurally valid PSD is not automatically a finished Live2D rig. |

## Standard layer order

The Live2D contract composes back-to-front. A later group is drawn over an
earlier group.

| Back to front | Layer names | Reason |
| --- | --- | --- |
| 1 | `BackHair` | Remains behind the body. |
| 2 | `Bottomwear`, `LegL`, `LegR` | Legs and the lower garment stay behind the torso. |
| 3 | `ArmL`, `ArmR` (or subdivided `UpperArm_*`/`Forearm_*`/`Hand_*`) | Arms stay behind the shirt and shoulder openings. |
| 4 | `Topwear` | Covers the inner edge of side-positioned arms. |
| 4b | `OverShirtSleeveL`, `OverShirtSleeveR`, `OverShirtBody` (only when an over-garment is added) | Worn over the shirt and behind the neck; the sleeves stay in front of the arms. |
| 5 | `Neck` | Appears over the body and clothing but under the face. |
| 6 | `Face` | Provides the base for all facial features. |
| 7 | `EyeWhite*`, `Eye*`, `Eyelash*`, `Eyebrow*`, `Nose`, `Mouth` | Facial features remain over the face base. |
| 8 | `FrontHair` | Covers the forehead and facial parts that pass behind it. |
| 9 | `Headwear` | Remains at the front. |

The exact machine-readable order is in `configs/layer-contract.json`. Structural
QA also enforces: body/arms/legs behind `Face`, facial parts over `Face`, and
`Face` + facial parts behind `FrontHair`.

This is a safe default for a front-facing character with arms beside the torso.
It is not a universal order for every pose. If a hand crosses in front of the
shirt, one arm layer cannot be both behind the shoulder opening and in front of
the shirt. That artwork must be split into back and front pieces, or the PSD
contract must be extended.

## Empty required layers (mouth)

A neutral source image has one mouth shape. If See-through cannot separate the
mouth, it writes an empty `mouth.png`, and QA records
`requiredIssues: [{ target: "Mouth", issue: "empty" }]` with
`productionReady=false`. The tool does not auto-fill a mouth. To repair it,
provide a transparent PNG on the same canvas that contains only the mouth, and
run:

```bash
npm run live2d4psd -- repair <job> --expressions <dir-with-mouth.png>
```

The supplied mouth must match the PSD canvas dimensions and should contain the
mouth drawing itself, not a skin-colored rectangle or a patch copied from the
face.
