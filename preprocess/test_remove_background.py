import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

from remove_background import MODEL, Segmenter, prepare, read_source


class NoModel:
    def predict(self, image):
        raise AssertionError("Existing alpha must skip model loading and inference.")


class PreprocessorTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.workspace = Path(self.temporary.name)
        self.source = self.workspace / "source.png"
        self.output = self.workspace / "output"

    def test_preserves_existing_soft_alpha_and_color(self):
        image = Image.new("RGBA", (16, 20))
        ImageDraw.Draw(image).rectangle((4, 3, 13, 17), fill=(17, 33, 64, 95))
        image.save(self.source)
        result = prepare(self.source, self.output, NoModel())
        self.assertEqual(result["method"], "existing-alpha")
        self.assertIsNone(result["model"])
        self.assertEqual(result["source"]["sha256"], hashlib.sha256(self.source.read_bytes()).hexdigest())
        cutout = self.output / "cutout.png"
        self.assertEqual(result["output"]["sha256"], hashlib.sha256(cutout.read_bytes()).hexdigest())
        with Image.open(cutout) as actual:
            self.assertEqual(actual.tobytes(), image.tobytes())
        with Image.open(self.output / "mask.png") as mask:
            self.assertEqual(mask.tobytes(), image.getchannel("A").tobytes())
        self.assertEqual(result, json.loads((self.output / "validation.json").read_text()))

    def test_segmented_mask_keeps_source_rgb_and_native_resolution(self):
        class FakeSegmenter:
            def predict(self, rgb):
                mask = Image.new("L", rgb.size)
                draw = ImageDraw.Draw(mask)
                draw.rectangle((2, 2, 10, 10), fill=255)
                draw.line((1, 2, 1, 10), fill=93)
                return mask, {"id": "test"}

        Image.new("RGB", (16, 20), "#2A6888").save(self.source)
        result = prepare(self.source, self.output, FakeSegmenter())
        self.assertEqual(result["method"], "segmented")
        with Image.open(self.output / "cutout.png") as image:
            self.assertEqual(image.size, (16, 20))
            self.assertEqual(image.getpixel((1, 2)), (42, 104, 136, 93))
            self.assertEqual(image.getpixel((2, 2)), (42, 104, 136, 255))
            self.assertEqual(image.getpixel((0, 2))[3], 0)

    def test_normalizes_exif_orientation(self):
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGB", (16, 20), "#ffffff").save(self.source, "JPEG", exif=exif)
        rgb, alpha, metadata = read_source(self.source)
        self.assertEqual((metadata["width"], metadata["height"], metadata["exifOrientation"]), (16, 20, 6))
        self.assertEqual(rgb.size, (20, 16))
        self.assertEqual(alpha.size, rgb.size)

    def test_rejects_empty_or_edge_touching_alpha(self):
        for alpha, message in [(0, "no visible"), (120, "touches an image edge")]:
            Image.new("RGBA", (16, 20), (255, 0, 0, alpha)).save(self.source)
            with self.assertRaisesRegex(ValueError, message):
                prepare(self.source, self.output, NoModel())
            self.assertFalse(self.output.exists())

    def test_rejects_invalid_formats_animation_and_limits(self):
        Image.new("RGB", (16, 20)).save(self.source, "GIF")
        with self.assertRaises(OSError):
            read_source(self.source)
        Image.new("RGB", (6001, 20)).save(self.source)
        with self.assertRaisesRegex(ValueError, "6000 px"):
            read_source(self.source)
        Image.new("RGB", (5000, 3300)).save(self.source)
        with self.assertRaisesRegex(ValueError, "16 megapixels"):
            read_source(self.source)
        with self.source.open("wb") as file:
            file.truncate(20 * 1024 * 1024 + 1)
        with self.assertRaisesRegex(ValueError, "20 MiB"):
            read_source(self.source)
        first = Image.new("RGBA", (16, 20), "red")
        second = Image.new("RGBA", first.size, "blue")
        first.save(self.source, save_all=True, append_images=[second])
        with self.assertRaisesRegex(ValueError, "multi-frame"):
            read_source(self.source)

    def test_detects_formats_from_bytes_and_rejects_truncated_data(self):
        misleading = self.workspace / "reference.jpg"
        for name in ("PNG", "JPEG", "WEBP"):
            with self.subTest(name=name):
                Image.effect_noise((64, 64), 40).convert("RGB").save(misleading, name)
                rgb, _, metadata = read_source(misleading)
                self.assertEqual(metadata["format"], name)
                self.assertEqual(rgb.size, (64, 64))
                data = misleading.read_bytes()
                misleading.write_bytes(data[:len(data) // 2])
                with self.assertRaises((OSError, SyntaxError)):
                    read_source(misleading)

    def test_rejects_png_with_damaged_image_data_checksum(self):
        Image.new("RGB", (16, 20), "blue").save(self.source)
        data = bytearray(self.source.read_bytes())
        chunk = data.index(b"IDAT")
        length = int.from_bytes(data[chunk - 4:chunk], "big")
        data[chunk + 4 + length] ^= 1
        self.source.write_bytes(data)
        with self.assertRaises(SyntaxError):
            read_source(self.source)

    def test_fails_closed_for_missing_and_wrong_checkpoints(self):
        with self.assertRaisesRegex(ValueError, "missing"):
            Segmenter(self.source).load()
        self.source.write_bytes(b"not an ONNX file")
        with self.assertRaisesRegex(ValueError, "byte count"):
            Segmenter(self.source).load()
        with self.source.open("wb") as file:
            file.truncate(MODEL["bytes"])
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            Segmenter(self.source).load()

    def test_cli_requires_approval_and_protects_existing_output(self):
        self.output.mkdir()
        (self.output / "previous.txt").write_text("keep")
        cli = Path(__file__).with_name("remove_background.py")
        command = [sys.executable, str(cli), "--input", str(self.source), "--out-dir", str(self.output)]
        denied = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(denied.returncode, 2)
        self.assertIn("--approved", denied.stderr)
        existing = subprocess.run(command + ["--approved"], capture_output=True, text=True)
        self.assertEqual(existing.returncode, 1)
        self.assertIn("already exists", existing.stderr)
        self.assertEqual((self.output / "previous.txt").read_text(), "keep")


if __name__ == "__main__":
    unittest.main()
