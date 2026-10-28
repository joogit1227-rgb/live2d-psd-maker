"""Verify the 45 -> 46 layer preparation with the existing independent reader."""
import argparse
import json
from pathlib import Path

from PIL import Image
from psd_tools import PSDImage

from verify_psd_roundtrip import digest, inspect
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison


def verify(folder):
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    source = folder / manifest["source"]["file"]
    output = folder / manifest["working"]["file"]
    before, before_arrays = inspect(source)
    after, after_arrays = inspect(output)
    original = [layer for layer in after["layers"] if layer["name"] != "Mouth_HalfOpen"]
    added = [layer for layer in after["layers"] if layer["name"] == "Mouth_HalfOpen"]
    half = Image.open(folder / manifest["halfOpen"]["file"]).convert("RGBA")
    checks = {
        "original45Exact": len(before["layers"]) == 45 and
        [metadata_without_index(layer) for layer in before["layers"]] ==
        [metadata_without_index(layer) for layer in original],
        "count46": len(after["layers"]) == 46,
        "halfHiddenExact": len(added) == 1 and not added[0]["visible"] and
        added[0]["rgbaSha256"] == digest(half.tobytes()),
        "documentAndIccExact": all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc")),
        "sourceHashExact": digest(source.read_bytes()) == manifest["source"]["sha256"],
        "workingHashExact": digest(output.read_bytes()) == manifest["working"]["sha256"],
    }
    appearance = pixel_comparison(layer_composite(before, before_arrays), layer_composite(after, after_arrays))
    cached = pixel_comparison(PSDImage.open(source).topil(apply_icc=False), PSDImage.open(output).topil(apply_icc=False))
    checks["visibleCompositeExact"] = appearance["exact"]
    checks["cachedCompositeExact"] = cached["exact"]
    report = {"ok": all(checks.values()), "reader": "psd-tools", "applyIcc": False,
              "checks": checks, "icc": before["icc"], "appearance": appearance, "cached": cached}
    (folder / "reports/prepared-independent.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", type=Path, required=True)
    result = verify(parser.parse_args().run)
    print(json.dumps(result))
    raise SystemExit(0 if result["ok"] else 1)
