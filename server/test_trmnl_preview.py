"""Tests for to_kindle_png() in trmnl-preview.py: how an 800x480 TRMNL screen
becomes the 600x800 portrait Kindle canvas. Sizes, modes and which rotation is
applied only; never pixel values.

Run: python3 -m unittest discover -s server -p "test_*.py"
"""

from __future__ import annotations

import importlib.util
import io
import os
import unittest
from unittest import mock

from PIL import Image

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))


def load_preview():
    # The file name has a hyphen, so it cannot be imported normally.
    spec = importlib.util.spec_from_file_location(
        "trmnl_preview", os.path.join(SERVER_DIR, "trmnl-preview.py")
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


preview = load_preview()


def png_bytes(size, mode="RGB"):
    buf = io.BytesIO()
    Image.new(mode, size, "white").save(buf, "PNG")
    return buf.getvalue()


class ToKindlePngTest(unittest.TestCase):
    def assert_canvas(self, img):
        self.assertEqual(img.size, (600, 800))
        self.assertEqual(img.mode, "L")

    def test_rotations_and_none_all_produce_the_portrait_canvas(self):
        for rotation in ("cw", "ccw", "none"):
            with self.subTest(rotation=rotation):
                self.assert_canvas(preview.to_kindle_png(png_bytes((800, 480)), rotation))

    def test_rgba_source_is_flattened_to_grayscale(self):
        self.assert_canvas(preview.to_kindle_png(png_bytes((800, 480), "RGBA"), "cw"))

    def test_cw_and_ccw_apply_opposite_quarter_turns(self):
        turns = []
        real = Image.Image.transpose

        def spy(self_, method, *a, **k):
            turns.append(method)
            return real(self_, method, *a, **k)

        with mock.patch.object(Image.Image, "transpose", spy):
            preview.to_kindle_png(png_bytes((800, 480)), "cw")
            preview.to_kindle_png(png_bytes((800, 480)), "ccw")
        self.assertEqual(
            turns,
            [Image.ROTATE_270, Image.ROTATE_90],  # type: ignore[attr-defined]
        )

    def test_the_screen_is_scaled_to_fit_not_stretched(self):
        # 800x480 upright fits 600 wide: letterboxed at 600x360. Rotated it is
        # 480x800: full height, 60 white pixels either side.
        sizes: dict[str, tuple[int, int]] = {}
        real = Image.Image.resize

        def spy(self_, size, *a, **k):
            sizes[self._current] = size
            return real(self_, size, *a, **k)

        with mock.patch.object(Image.Image, "resize", spy):
            for rotation in ("none", "cw", "ccw"):
                self._current = rotation
                preview.to_kindle_png(png_bytes((800, 480)), rotation)
        self.assertEqual(sizes, {"none": (600, 360), "cw": (480, 800), "ccw": (480, 800)})

    def test_none_does_not_rotate(self):
        with mock.patch.object(Image.Image, "transpose", side_effect=AssertionError("rotated")):
            self.assert_canvas(preview.to_kindle_png(png_bytes((800, 480)), "none"))

    def test_an_already_portrait_source_still_fits_the_canvas(self):
        self.assert_canvas(preview.to_kindle_png(png_bytes((600, 800)), "none"))


if __name__ == "__main__":
    unittest.main()
