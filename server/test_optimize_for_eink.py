"""Tests for optimize-for-eink.py, the Pillow pass every production render goes through.

Sizes, modes, formats and exit codes only: never pixel values or appearance
(node-canvas output is not trustworthy on every machine; see NIGHT_SHIFT.md).

Run: python3 -m unittest discover -s server -p "test_*.py"
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from typing import Any

from PIL import Image

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(SERVER_DIR, "optimize-for-eink.py")


def run_script(*args):
    return subprocess.run(
        [sys.executable, SCRIPT, *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},  # the script prints emoji
    )


class OptimizeForEinkTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = self._tmp.name

    def path(self, name):
        return os.path.join(self.dir, name)

    def make_image(self, name, mode, size):
        p = self.path(name)
        color: Any = {"RGBA": (10, 20, 30, 128), "RGB": (10, 20, 30), "L": 128}[mode]
        Image.new(mode, size, color).save(p, "PNG")
        return p

    def assert_eink_png(self, p):
        with Image.open(p) as out:
            self.assertEqual(out.format, "PNG")
            self.assertEqual(out.size, (600, 800))
            self.assertEqual(out.mode, "L")
            self.assertNotIn("transparency", out.info)

    def test_rgba_300x400_becomes_600x800_grayscale_png(self):
        src = self.make_image("in.png", "RGBA", (300, 400))
        out = self.path("out.png")
        result = run_script(src, "-o", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_eink_png(out)

    def test_600x800_grayscale_keeps_its_size(self):
        src = self.make_image("in.png", "L", (600, 800))
        out = self.path("out.png")
        result = run_script(src, "-o", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_eink_png(out)

    def test_default_output_name_sits_next_to_the_input(self):
        src = self.make_image("shot.png", "RGB", (600, 800))
        result = run_script(src)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_eink_png(self.path("shot_eink_optimized.png"))
        self.assertTrue(os.path.exists(src), "the input is left alone")

    def test_missing_input_exits_1_with_the_reason_on_stderr(self):
        result = run_script(self.path("nope.png"), "-o", self.path("out.png"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("not found", result.stderr)
        self.assertFalse(os.path.exists(self.path("out.png")))

    def test_non_image_input_exits_1_with_the_reason_on_stderr(self):
        # generate.js only captures stderr, so the reason has to be there for
        # its "E-ink optimization failed (code 1)" warning to say why.
        bad = self.path("bad.png")
        with open(bad, "w") as f:
            f.write("this is not a PNG")
        result = run_script(bad, "-o", self.path("out.png"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("Error optimizing image", result.stderr)
        self.assertNotIn("Error optimizing image", result.stdout)
        self.assertFalse(os.path.exists(self.path("out.png")))

    def test_check_reports_without_writing(self):
        src = self.make_image("in.png", "RGBA", (300, 400))
        before = sorted(os.listdir(self.dir))
        result = run_script(src, "--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Needs optimization", result.stdout)
        self.assertEqual(sorted(os.listdir(self.dir)), before, "--check must not write files")

        ok = self.make_image("ok.png", "L", (600, 800))
        before = sorted(os.listdir(self.dir))
        result = run_script(ok, "--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("E-ink compatible", result.stdout)
        self.assertEqual(sorted(os.listdir(self.dir)), before, "--check must not write files")

    def test_check_on_a_non_image_reports_on_stderr_and_writes_nothing(self):
        bad = self.path("bad.png")
        with open(bad, "w") as f:
            f.write("nope")
        before = sorted(os.listdir(self.dir))
        result = run_script(bad, "--check")
        self.assertIn("Error checking compatibility", result.stderr)
        self.assertEqual(sorted(os.listdir(self.dir)), before)


if __name__ == "__main__":
    unittest.main()
