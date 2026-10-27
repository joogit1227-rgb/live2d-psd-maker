import sys
from pathlib import Path
import unittest

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from expression_variants import extract_eye, check_similarity, presets, EYES, MOUTHS


class EyeVariantsTest(unittest.TestCase):
    def test_rgb_preserved_and_skin_and_pink_removed(self):
        source = Image.new("RGB", (30, 20), (254, 223, 202))
        draw = ImageDraw.Draw(source)
        draw.line((4, 12, 25, 12), fill=(30, 25, 22), width=2)
        draw.rectangle((0, 0, 2, 2), fill=(240, 150, 180))
        result = np.asarray(extract_eye(source, (0, 0, 30, 20)))
        np.testing.assert_array_equal(result[:, :, :3], np.asarray(source))
        self.assertEqual(int(result[0, :, 3].sum()), 0)
        self.assertTrue(np.all(result[12, 4:26, 3] == 255))
        self.assertEqual(int(result[0:3, 0:3, 3].sum()), 0)

    def test_unsupported_transform_rejected(self):
        check_similarity([0.5, 0.1, -0.1, 0.5, 10, 20])
        with self.assertRaises(ValueError):
            check_similarity([0.5, 0, 0, 0.8, 10, 20])
        with self.assertRaises(ValueError):
            check_similarity([float("nan"), 0, 0, 1, 0, 0])

    def test_eye_selection_does_not_depend_on_mouth(self):
        variants = presets()["presets"]
        self.assertEqual(len(variants), 12)
        self.assertEqual(len({preset["id"] for preset in variants}), 12)
        for eye in EYES:
            selected = [preset for preset in variants if preset["eyes"] == eye]
            eye_flags = [{name: preset["visibility"][name] for names in EYES.values() for name in names} for preset in selected]
            self.assertTrue(all(flags == eye_flags[0] for flags in eye_flags))
        for preset in variants:
            self.assertEqual(sum(preset["visibility"][name] for name in MOUTHS.values()), 1)
            self.assertTrue(preset["visibility"]["Nose"])
            self.assertFalse(preset["visibility"]["Smile_Jaw"])

    def test_reference_mouth_choices_hide_both_spare_mouths(self):
        choices = {**MOUTHS, "normal": "Mouth_Normal", "angry": "Mouth_Punsuka"}
        for preset in presets(choices)["presets"]:
            self.assertFalse(preset["visibility"]["Mouth"])
            self.assertFalse(preset["visibility"]["Mouth_Angry"])
            self.assertEqual(sum(preset["visibility"][name] for name in choices.values()), 1)


if __name__ == "__main__":
    unittest.main()
