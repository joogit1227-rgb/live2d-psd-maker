import sys
from pathlib import Path
import unittest

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from restore_nose import extract_mark, similarity, iris_centers


class NoseTest(unittest.TestCase):
    def test_extract_only_mark_preserving_rgb(self):
        image = Image.new("RGB", (20, 30), (254, 223, 202))
        ImageDraw.Draw(image).line((9, 8, 10, 21), fill=(190, 154, 139), width=2)
        mark = extract_mark(image, (0, 0, 20, 30))
        raw = np.asarray(mark)
        np.testing.assert_array_equal(raw[:, :, :3], np.asarray(image))
        self.assertEqual(int(raw[0, :, 3].sum()), 0)
        self.assertTrue(np.any(raw[:, :, 3]))
        self.assertLess(np.count_nonzero(raw[:, :, 3]), 60)

    def test_similarity_maps_anchors_without_stretch(self):
        matrix, scale, angle = similarity([[0, 0], [10, 0]], [[5, 6], [5, 11]])
        a, b, c, d, e, f = matrix
        self.assertAlmostEqual(scale, 0.5)
        self.assertAlmostEqual(angle, 90)
        self.assertAlmostEqual(a * 10 + e, 5)
        self.assertAlmostEqual(b * 10 + f, 11)
        self.assertAlmostEqual(a * a + b * b, c * c + d * d)
        with self.assertRaises(ValueError):
            similarity([[0, 0], [0, 0]], [[0, 0], [1, 1]])

    def test_missing_eyes_and_outside_crop_rejected(self):
        image = Image.new("RGB", (20, 30), (254, 223, 202))
        with self.assertRaises(ValueError):
            iris_centers(image, (0, 0, 20, 30))
        with self.assertRaises(ValueError):
            extract_mark(image, (-1, 0, 20, 30))


if __name__ == "__main__":
    unittest.main()
