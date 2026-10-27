"""Angle-dependent view masks must never become edits to source textures."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import cv2
import numpy as np
from PIL import Image

spec = importlib.util.spec_from_file_location(
    "arm_overlap", Path(__file__).resolve().parents[1] / "scripts/arm_overlap.py")
arm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(arm)


def rectangle(top, bottom):
    array = np.zeros((96, 96, 4), dtype=np.uint8)
    array[:, :, :3] = [17, 21, 25]
    array[top:bottom, 39:60] = [215, 155, 115, 255]
    array[top:bottom, 39, 3] = 1
    return array


def fixture():
    before = {f"{part}_R": rectangle(top, bottom) for part, top, bottom in (
        ("Shoulder", 8, 24), ("UpperArm", 16, 48), ("Elbow", 40, 66),
        ("Forearm", 44, 76), ("Hand", 68, 92))}
    joints = {"shoulder": np.array([49., 18.]), "elbow": np.array([49., 46.]),
              "wrist": np.array([49., 72.])}
    ends = arm.endpoints(before, joints, "R")
    after = {name: original.copy() for name, original in before.items()}
    for name, original in before.items():
        for pivot, outward, _ in ends[name]:
            delta, _ = arm.extend_end(original, pivot, outward, 8)
            mask = (delta[:, :, 3] > 0) & (after[name][:, :, 3] == 0)
            after[name][mask] = delta[mask]
    return before, after, joints


class ControlledPreviewTests(unittest.TestCase):
    def render(self, before, after, joints, angle, enabled=True):
        geometry = arm.joint_preview_geometry(before, joints, "R", "elbow")
        return arm.controlled_joint_frame(before, after, joints["elbow"], geometry,
                                          ("Forearm", "Hand"), angle, (192, 192),
                                          np.array([96, 96]), enabled)

    def test_dangling_original_ends_are_hidden_only_by_separate_view_masks(self):
        before, after, joints = fixture()
        snapshot = {name: (original.copy(), after[name].copy()) for name, original in before.items()}
        for angle in (15, 30, 45, -15, -30, -45):
            _, _, masks, underlays, stats, bridge = self.render(before, after, joints, angle)
            self.assertEqual(masks["Elbow_R"][62, 49], 0)
            self.assertGreater(sum(item["maskedOriginalPixels"] for item in stats), 0)
            self.assertGreater((bridge[:, :, 3] > 0).sum(), 0)
            for name, delta in underlays.items():
                added = delta[:, :, 3] > 0
                self.assertFalse((added & (before[name][:, :, 3] > 0)).any())
                self.assertTrue(np.all(after[name][added, 3] > 0))
                reconstructed = before[name].copy()
                reconstructed[added] = delta[added]
                self.assertTrue(arm.check_pixels(before[name], reconstructed, delta, 8)["pass"])
        for name, (original, completed) in snapshot.items():
            np.testing.assert_array_equal(before[name], original)
            np.testing.assert_array_equal(after[name], completed)

    def test_neutral_and_off_are_exactly_the_legacy_original_rotation(self):
        before, after, joints = fixture()
        for angle, enabled in ((0, True), (30, False), (-45, False)):
            frame, _, masks, underlays, _, bridge = self.render(before, after, joints, angle, enabled)
            fixed, moving = [], []
            for name, original in before.items():
                rotates = name.split("_")[0] in ("Forearm", "Hand")
                matrix = cv2.getRotationMatrix2D(tuple(joints["elbow"]), angle if rotates else 0, 1)
                matrix[:, 2] += np.array([96, 96]) - joints["elbow"]
                (moving if rotates else fixed).append(arm.warp_rgba(original, matrix, (192, 192)))
            expected = arm.composite([arm.composite(fixed), arm.composite(moving)])
            np.testing.assert_array_equal(frame, expected)
            self.assertTrue(all(np.all(mask == 255) for mask in masks.values()))
            self.assertFalse(any(delta[:, :, 3].any() for delta in underlays.values()))
            self.assertFalse(bridge[:, :, 3].any())

    def test_skin_underlay_does_not_extrapolate_the_elbow_crease(self):
        before, after, joints = fixture()
        before["Forearm_R"][47:50, 43:56, :3] = [110, 65, 45]
        geometry = arm.joint_preview_geometry(before, joints, "R", "elbow")
        np.testing.assert_array_equal(geometry["colours"][1], [215, 155, 115])

    def test_original_cut_alpha_fades_do_not_become_a_translucent_joint_seam(self):
        before, after, joints = fixture()
        # Real split layers fade in at cuts. Their alpha must remain unchanged
        # in the texture, while a separate view underlay backs the joint skin.
        before["Forearm_R"][44:60, 40:60, 3] = 100
        after["Forearm_R"][44:60, 40:60, 3] = 100
        frame, _, _, _, _, bridge = self.render(before, after, joints, 30)
        self.assertTrue(np.all(frame[94:99, 94:99, 3] == 255))
        self.assertTrue(np.all(before["Forearm_R"][44:60, 40:60, 3] == 100))
        self.assertGreater((bridge[:, :, 3] > 0).sum(), 0)

    def test_bisector_mask_changes_with_bend_direction(self):
        before, after, joints = fixture()
        positive = self.render(before, after, joints, 30)[2]["Elbow_R"]
        negative = self.render(before, after, joints, -30)[2]["Elbow_R"]
        self.assertFalse(np.array_equal(positive, negative))
        self.assertNotEqual(positive[46, 40], negative[46, 40])

    def test_saved_masks_underlays_fallback_and_source_hashes(self):
        jobs = arm.PROJECT_ROOT / ".still2rig-psd/jobs"
        with tempfile.TemporaryDirectory(prefix="joint-preview-test-", dir=jobs) as directory:
            root = Path(directory)
            (root / "processed/layers").mkdir(parents=True)
            (root / "processed/pose").mkdir()
            (root / "job.json").write_text("{}")
            before, _, joints = fixture()
            for name, original in before.items():
                Image.fromarray(original).save(root / "processed/layers" / f"{name}.png")
            rig = {"candidates": [{"target": name, "quality": "accepted"} for name in before]}
            (root / "processed/pose/rig-manifest.json").write_text(json.dumps(rig))
            points = {f"r_{name}": {"x": float(point[0]), "y": float(point[1]), "confidence": 1}
                      for name, point in joints.items()}
            (root / "processed/pose/pose-landmarks.json").write_text(json.dumps({"imageWidth": 96, "joints": points}))
            protected = {file: arm.digest(file) for file in root.rglob("*") if file.is_file()}
            result = arm.run(root, "R", 8, "controlled")
            output = arm.PROJECT_ROOT / result["directory"]
            report = json.loads((output / "manifest.json").read_text())
            self.assertTrue(report["controlledPreview"]["previewOnly"])
            for joint in ("elbow", "wrist"):
                folder = output / f"rotation-controlled/{joint}_R"
                details = json.loads((folder / "manifest.json").read_text())
                self.assertTrue(details["rotation"][0]["neutralOrOffExact"])
                self.assertTrue((folder / "masks/+045/Forearm_R.png").is_file())
                self.assertTrue((folder / "underlays/+045/Forearm_R.png").is_file())
            self.assertEqual({file: arm.digest(file) for file in protected}, protected)
            Image.fromarray(np.zeros((96, 96, 4), dtype=np.uint8)).save(root / "processed/layers/Hand_R.png")
            fallback = arm.run(root, "R", 8, "controlled")
            folder = arm.PROJECT_ROOT / fallback["directory"] / "rotation-controlled/wrist_R"
            details = json.loads((folder / "manifest.json").read_text())
            self.assertTrue(details["geometryFailure"])
            self.assertTrue(all(row["status"] == "fallback" for row in details["rotation"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
