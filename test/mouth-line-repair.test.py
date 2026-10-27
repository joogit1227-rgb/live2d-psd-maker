import sys
from pathlib import Path
import unittest

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from repair_mouth_lines import fit_painted_stroke, continuity


class MouthLineTest(unittest.TestCase):
    def test_import_keeps_bounds_and_outside_rgba(self):
        source = Image.new("RGBA", (50, 30), (17, 99, 205, 0))
        ImageDraw.Draw(source).line((15, 14, 34, 18), fill=(150, 110, 90, 255), width=2)
        paint = Image.new("RGBA", (160, 80))
        ImageDraw.Draw(paint).arc((20, -15, 139, 59), 10, 170, fill=(105, 85, 80, 255), width=8)
        result, _, box = fit_painted_stroke(source, paint)
        self.assertEqual(source.getchannel("A").getbbox(), result.getchannel("A").getbbox())
        mask = np.ones((30, 50), dtype=bool)
        l, t, r, b = box
        mask[t:b, l:r] = False
        np.testing.assert_array_equal(np.asarray(source)[mask], np.asarray(result)[mask])

    def test_empty_paint_rejected(self):
        source = Image.new("RGBA", (20, 10))
        ImageDraw.Draw(source).line((2, 4, 17, 5), fill=(100, 80, 70, 255), width=2)
        with self.assertRaises(ValueError):
            fit_painted_stroke(source, Image.new("RGBA", (160, 80)))


if __name__ == "__main__":
    unittest.main()
