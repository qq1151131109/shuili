"""Known levels are drawn independently of the recognizer's calculations."""
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from recognizer import analyze

ROOT = Path(__file__).resolve().parents[1]


def staff_fixture(water_y, height=700):
    image = Image.new("RGB", (800, height), (118, 108, 92))
    draw = ImageDraw.Draw(image)
    draw.rectangle((250, 20, 490, 650), fill="white")
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 39)
    # 0.9 m at y=100, 0.8 at y=200, 0.7 at y=300, etc.
    for y, text in [(100, "0.9"), (200, "0.8"), (300, "0.7"), (400, "0.6"), (500, "0.5"), (600, "0.4")]:
        draw.text((380, y - 8), text, font=font, fill="black", anchor="ls")
        draw.rectangle((270, y - 5, 357, y), fill="black")
        for offset in [20, 40, 60, 80]:
            draw.rectangle((270, y + offset - 5, 315, y + offset), fill="black")
    draw.rectangle((0, water_y, 799, height - 1), fill=(95, 118, 126))
    # Visible texture helps distinguish water from uniform empty background.
    for y in range(water_y + 5, height, 17):
        draw.line((0, y, 799, y + 2), fill=(109, 133, 140), width=2)
    return np.array(image)


def centimetre_fixture(water_y):
    """Yellow cm ruler, integers increasing upward: 80 at y=100 ... 30 at y=600."""
    image = Image.new("RGB", (800, 700), (118, 108, 92))
    draw = ImageDraw.Draw(image)
    draw.rectangle((280, 20, 470, 650), fill=(212, 180, 34))
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 39)
    unit_font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 30)
    for index, y in enumerate(range(100, 601, 100)):
        draw.text((380, y - 8), str(80 - index * 10), font=font, fill="black", anchor="ls")
        draw.rectangle((300, y - 5, 360, y), fill="black")
        for offset in [20, 40, 60, 80]:
            draw.rectangle((300, y + offset - 4, 336, y + offset), fill="black")
    draw.text((380, 55), "cm", font=unit_font, fill="black", anchor="ls")
    draw.rectangle((0, water_y, 799, 699), fill=(95, 118, 126))
    for y in range(water_y + 5, 700, 17):
        draw.line((0, y, 799, y + 2), fill=(109, 133, 140), width=2)
    return np.array(image)


def oblique_fixture(water_y, strength=0.22):
    """Shear-warp the staff fixture so the gauge is viewed at an angle."""
    source = staff_fixture(water_y)
    h, w = source.shape[:2]
    matrix = np.asarray([[1, strength, -strength * h * 0.5], [0, 1, 0]], dtype=np.float64)
    # Water colour border: the river extends beyond the frame.
    return cv2.warpAffine(source, matrix, (w + int(strength * h), h),
                          borderMode=cv2.BORDER_CONSTANT, borderValue=(95, 118, 126))


class RecognitionTests(unittest.TestCase):
    def test_reads_water_contact_not_lowest_visible_number(self):
        result = analyze(staff_fixture(340))
        self.assertEqual(result["status"], "estimated", result)
        self.assertAlmostEqual(result["level_m"], 0.66, delta=0.02)

    def test_waterline_moves_with_water_not_image_bottom(self):
        result = analyze(staff_fixture(460))
        self.assertEqual(result["status"], "estimated", result)
        self.assertAlmostEqual(result["level_m"], 0.54, delta=0.02)

    def test_oblique_view_keeps_reading(self):
        result = analyze(oblique_fixture(340))
        self.assertEqual(result["status"], "estimated", result)
        self.assertAlmostEqual(result["level_m"], 0.66, delta=0.03)

    def test_centimetre_scale_converts_to_metres(self):
        result = analyze(centimetre_fixture(350))
        self.assertEqual(result["status"], "estimated", result)
        self.assertAlmostEqual(result["level_m"], 0.55, delta=0.02)

    def test_dry_gauge_above_water_has_no_reading(self):
        result = analyze(staff_fixture(800, height=1000))
        self.assertEqual(result["status"], "unreadable", result)
        self.assertIsNone(result["level_m"])

    def test_blank_image_has_no_invented_reading(self):
        result = analyze(np.full((600, 800, 3), 180, dtype=np.uint8))
        self.assertEqual(result["status"], "unreadable")
        self.assertIsNone(result["level_m"])

    def test_integer_pillars_do_not_assume_metres(self):
        result = analyze(np.array(Image.open(ROOT / "非摄像头图1.jpg").convert("RGB")))
        self.assertEqual(result["status"], "unreadable", result)
        self.assertIsNone(result["level_m"])

    def test_camera_photo_reads_water_below_lowest_label(self):
        """真实照片回归：水线必须落在最低刻度之下，不能被尺顶的“1.1”标签行骗到。"""
        result = analyze(np.array(Image.open(ROOT / "摄像头图1.jpg").convert("RGB")))
        self.assertEqual(result["status"], "estimated", result)
        self.assertAlmostEqual(result["level_m"], 0.36, delta=0.03)
        lowest_label_y = max(anchor["y"] for anchor in result["anchors"])
        self.assertGreater(result["waterline"]["y"], lowest_label_y, result)


if __name__ == "__main__":
    unittest.main()
