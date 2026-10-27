"""Pixel invariants, diagnostics and read-only pipeline regression tests."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location(
    "arm_overlap", Path(__file__).resolve().parents[1] / "scripts" / "arm_overlap.py")
arm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(arm)


def rectangle(height=96, width=96, top=12, bottom=48):
    array = np.zeros((height, width, 4), dtype=np.uint8)
    # Nonzero RGB in transparent pixels must also survive outside delta.
    array[:, :, :3] = [17, 21, 25]
    array[top:bottom, 39:60] = [215, 155, 115, 255]
    array[top:bottom, 39, 3] = 1
    array[top:bottom, 40, 3] = 100
    array[top:bottom, 59, 3] = 150
    return array


class CompletionTests(unittest.TestCase):
    def test_visible_pixels_transparency_distance_and_delta(self):
        before = rectangle()
        for pixels in (1, 4, 12):
            delta, report = arm.extend_end(before, [49, 46], [0, 1], pixels)
            after = before.copy()
            added = delta[:, :, 3] > 0
            after[added] = delta[added]
            qa = arm.check_pixels(before, after, delta, pixels)
            self.assertTrue(qa["pass"], qa)
            self.assertGreater(qa["addedPixels"], 0)
            self.assertLessEqual(report["maxExtensionPx"], pixels)
            protected = before[:, :, 3] > 0
            np.testing.assert_array_equal(before[protected], after[protected])
            np.testing.assert_array_equal(before[~added], after[~added])
            self.assertFalse((added & protected).any())
            # Independent bound for this rectangular fixture's horizontal cut.
            self.assertLessEqual(np.where(added)[0].max(), 47 + pixels)
            # Completion is confined to the cut, not either side of the shaft.
            self.assertFalse(added[:40].any())

    def test_zero_disables_completion_exactly(self):
        before = rectangle()
        delta, report = arm.extend_end(before, [49, 46], [0, 1], 0)
        self.assertFalse(delta.any())
        self.assertEqual(report["status"], "disabled")
        self.assertTrue(arm.check_pixels(before, before.copy(), delta, 0)["pass"])

    def test_verifier_rejects_modified_visible_pixels_and_excess_width(self):
        before = rectangle()
        after = before.copy()
        after[30, 45, 0] += 1
        self.assertFalse(arm.check_pixels(before, after, np.zeros_like(before), 4)["pass"])
        delta = np.zeros_like(before)
        delta[60, 49] = [215, 155, 115, 255]
        after = before.copy()
        after[60, 49] = delta[60, 49]
        self.assertFalse(arm.check_pixels(before, after, delta, 4)["checks"]["withinCompletionPx"])

    def test_slanted_axis_and_canvas_edge(self):
        before = rectangle(top=60, bottom=96)
        delta, _ = arm.extend_end(before, [49, 94], [0.1, 1], 12)
        after = before.copy()
        added = delta[:, :, 3] > 0
        after[added] = delta[added]
        self.assertTrue(arm.check_pixels(before, after, delta, 12)["pass"])
        self.assertFalse(added[:60].any())
        # Normalized diagonal directions can round just below length 1.
        diagonal = arm.unit([37.7, 177.8])
        np.testing.assert_allclose(arm.unit(diagonal), diagonal)

    def test_bad_geometry_fails_without_touching_source(self):
        before = rectangle()
        original = before.copy()
        for pivot, direction in (([1000, 1000], [0, 1]), ([49, 46], [0, 0])):
            with self.assertRaises(ValueError):
                arm.extend_end(before, pivot, direction, 8)
        np.testing.assert_array_equal(before, original)
        with self.assertRaises(ValueError):
            arm.extend_end(np.zeros_like(before), [49, 46], [0, 1], 8)

    def test_diagnostics_distinguish_connection_from_gap(self):
        a = rectangle(top=12, bottom=40)
        b = rectangle(top=40, bottom=70)
        self.assertTrue(arm.join_metrics(a, b, [49, 40], 24)["connected"])
        b[:48, :, 3] = 0
        self.assertFalse(arm.join_metrics(a, b, [49, 40], 24)["connected"])


class PipelineTests(unittest.TestCase):
    def setUp(self):
        jobs = arm.PROJECT_ROOT / ".still2rig-psd" / "jobs"
        jobs.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix="arm-overlap-test-", dir=jobs)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "job.json").write_text('{"state":"production-structure-ready"}')
        (self.root / "output").mkdir()
        (self.root / "output" / "original.psd").write_bytes(b"PSD sentinel, never overwrite")
        layer_dir = self.root / "processed" / "layers"
        layer_dir.mkdir(parents=True)
        self.pose = self.root / "processed" / "pose"
        self.pose.mkdir()
        candidates, joints = [], {}
        for side in ("R", "L"):
            for part, top, bottom in (("UpperArm", 12, 48), ("Forearm", 44, 76), ("Hand", 72, 92)):
                name = f"{part}_{side}"
                Image.fromarray(rectangle(top=top, bottom=bottom)).save(layer_dir / f"{name}.png")
                candidates.append({"target": name, "quality": "accepted"})
            for name, y in (("shoulder", 12), ("elbow", 46), ("wrist", 74)):
                joints[f"{side.lower()}_{name}"] = {"x": 49, "y": y, "confidence": 1}
        (self.pose / "rig-manifest.json").write_text(json.dumps({"candidates": candidates, "overlap_px": 40}))
        self.landmarks = {"imageWidth": 96, "joints": joints}
        self.save_landmarks()

    def save_landmarks(self):
        (self.pose / "pose-landmarks.json").write_text(json.dumps(self.landmarks))

    def manifest(self, result):
        root = arm.PROJECT_ROOT / result["directory"]
        return root, json.loads((root / "manifest.json").read_text())

    def test_saved_artifacts_rotation_and_original_job_unchanged(self):
        hashes = {p: arm.digest(p) for p in self.root.rglob("*") if p.is_file()}
        root, report = self.manifest(arm.run(self.root, "R", 8))
        self.assertTrue(report["pixelChecksPass"])
        self.assertTrue(report["sourceFilesUnchanged"])
        self.assertEqual({p: arm.digest(p) for p in hashes}, hashes)
        self.assertGreater(sum(p["addedPixels"] for p in report["parts"]), 0)
        self.assertEqual({r["angleDegrees"] for r in report["rotation"]}, set(arm.ANGLES))
        self.assertEqual({r["joint"] for r in report["rotation"]}, {"elbow", "wrist"})
        self.assertEqual(len(report["rotation"]), 14)
        for preview in report["rotation"]:
            for state in ("before", "after"):
                self.assertEqual(arm.read_rgba(root / preview[state]).shape[2], 4)
                self.assertIn("overlapPixels", preview["metrics"][state])
                self.assertIn("connected", preview["metrics"][state])
        self.assertTrue((root / "contact-sheet.jpg").is_file())
        self.assertTrue((root / "rotation" / "contact-sheet.jpg").is_file())
        for part in report["parts"]:
            name = part["target"] + ".png"
            self.assertEqual(arm.digest(root / "before" / name), hashes[self.root / "processed" / "layers" / name])

    def test_both_sides_disabled_and_unique_runs(self):
        first = arm.run(self.root, "both", 0)
        root, report = self.manifest(first)
        self.assertEqual(len(report["parts"]), 6)
        self.assertEqual(first["addedPixels"], 0)
        for part in report["parts"]:
            name = part["target"] + ".png"
            np.testing.assert_array_equal(arm.read_rgba(root / "before" / name), arm.read_rgba(root / "after" / name))
            self.assertEqual(arm.digest(root / "before" / name), arm.digest(root / "after" / name))
        second = arm.run(self.root, "R", 0)
        self.assertNotEqual(first["runId"], second["runId"])
        self.assertTrue((root / "manifest.json").is_file())

    def test_invalid_inputs_rejected_before_writes(self):
        for pixels in (-1, 0.5, 257):
            with self.assertRaises(ValueError):
                arm.run(self.root, "R", pixels)
        self.landmarks["joints"]["r_elbow"]["x"] = float("nan")
        self.save_landmarks()
        with self.assertRaises(ValueError):
            arm.run(self.root, "R", 8)
        self.assertFalse((self.root / "processed" / "arm-overlap").exists())

    def test_optional_shoulder_elbow_bands_and_missing_candidate(self):
        rig_file = self.pose / "rig-manifest.json"
        rig = json.loads(rig_file.read_text())
        for part, top, bottom in (("Shoulder", 12, 26), ("Elbow", 40, 54)):
            target = part + "_R"
            Image.fromarray(rectangle(top=top, bottom=bottom)).save(
                self.root / "processed" / "layers" / (target + ".png"))
            rig["candidates"].append({"target": target, "quality": "accepted"})
        rig_file.write_text(json.dumps(rig))
        _, report = self.manifest(arm.run(self.root, "R", 4))
        self.assertEqual([p["target"] for p in report["parts"]], [p + "_R" for p in arm.CHAIN])
        self.assertTrue(report["pixelChecksPass"])
        (self.root / "processed" / "layers" / "Forearm_R.png").unlink()
        with self.assertRaises(FileNotFoundError):
            arm.run(self.root, "R", 4)

    def test_part_failure_saves_unmodified_fallback(self):
        layer = self.root / "processed" / "layers" / "Hand_R.png"
        Image.fromarray(np.zeros((96, 96, 4), dtype=np.uint8)).save(layer)
        root, report = self.manifest(arm.run(self.root, "R", 8))
        hand = next(p for p in report["parts"] if p["target"] == "Hand_R")
        self.assertEqual(report["status"], "partial")
        self.assertEqual(hand["status"], "fallback")
        self.assertTrue(hand["pass"])
        np.testing.assert_array_equal(arm.read_rgba(root / "before" / layer.name), arm.read_rgba(root / "after" / layer.name))
        self.assertEqual(arm.digest(root / "before" / layer.name), arm.digest(root / "after" / layer.name))


if __name__ == "__main__":
    unittest.main(verbosity=2)
