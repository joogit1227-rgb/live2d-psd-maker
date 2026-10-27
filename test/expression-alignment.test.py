import importlib.util
from pathlib import Path
import unittest

from PIL import Image

spec = importlib.util.spec_from_file_location("align", Path(__file__).resolve().parents[1] / "scripts/align_expressions.py")
align = importlib.util.module_from_spec(spec)
spec.loader.exec_module(align)


class TransformTest(unittest.TestCase):
    def test_exact_translation_including_hidden_rgb(self):
        image = Image.new("RGBA", (2, 1))
        image.putdata([(210, 100, 40, 1), (10, 200, 30, 0)])
        result, method = align.transform_part(image, {"resolved": {"matrix": [1, 0, 0, 1, -98, -197]},
                                                       "sourceRect": [100, 200, 102, 201]}, (10, 10))
        self.assertEqual(method, "integer-translation-exact")
        self.assertEqual(result.getpixel((2, 3)), (210, 100, 40, 1))
        self.assertEqual(result.getpixel((3, 3)), (10, 200, 30, 0))

    def test_clockwise_rotation_and_transparency(self):
        image = Image.new("RGBA", (3, 1), (220, 40, 30, 255))
        result, method = align.transform_part(image, {"resolved": {"matrix": [0, 1, -1, 0, 5, 2]},
                                                       "sourceRect": [0, 0, 3, 1]}, (10, 10))
        self.assertEqual(method, "premultiplied-bicubic")
        self.assertEqual(result.getchannel("A").getbbox(), (4, 2, 5, 5))
        self.assertEqual(result.getpixel((0, 0)), (0, 0, 0, 0))

    def test_premultiplication_avoids_hidden_rgb_fringe(self):
        image = Image.new("RGBA", (2, 1))
        image.putdata([(255, 0, 0, 255), (0, 0, 255, 0)])
        result, _ = align.transform_part(image, {"resolved": {"matrix": [2, 0, 0, 2, 1.25, 1]},
                                                  "sourceRect": [0, 0, 2, 1]}, (10, 10))
        visible = [pixel for pixel in result.getdata() if pixel[3]]
        self.assertTrue(visible)
        self.assertTrue(all(pixel[0] > 240 and pixel[2] == 0 for pixel in visible))


if __name__ == "__main__":
    unittest.main()
