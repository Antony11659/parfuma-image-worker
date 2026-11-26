"""Generate owned synthetic foregrounds, benchmark CPU inference, and render review sheets."""
import time

STARTED = time.perf_counter()

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from remove_background import DEFAULT_MODEL, Segmenter, elapsed, peak_mib, prepare


def fixture_images(path):
    dark = Image.open(path).convert("RGBA")
    yield "dark-on-white", dark, "#ffffff"
    width, height = 768, 1024
    for name, field, fill in [
        ("white-on-contrast", "#17536d", (249, 245, 231, 255)),
        ("complex-silhouette", "#ede1c4", (37, 74, 100, 255)),
        ("reflective", "#8d9ca1", (211, 219, 225, 255)),
        ("translucent", "#e1e8ec", (88, 171, 194, 95)),
    ]:
        bottle = Image.new("RGBA", (width * 2, height * 2))
        draw = ImageDraw.Draw(bottle)
        draw.rounded_rectangle((385, 665, 1150, 1710), radius=126, fill=fill)
        draw.rounded_rectangle((600, 345, 938, 750), radius=48, fill=fill)
        draw.rounded_rectangle((463, 439, 1074, 700), radius=48, fill=fill)
        if name == "complex-silhouette":
            draw.rounded_rectangle((266, 300, 1250, 650), radius=140, fill=fill)
            draw.rounded_rectangle((330, 357, 1200, 580), radius=100, fill=(0, 0, 0, 0))
            for x in range(380, 1140, 55):
                draw.line((x, 580, x + 40, 650), fill=fill, width=13)
            draw.line((1160, 753, 1214, 1070, 1178, 1200), fill=fill, width=18)
        if name == "reflective":
            for x in range(410, 1130):
                value = int(119 + 103 * np.cos((x - 470) / 47))
                draw.line((x, 762, x, 1590), fill=(value, min(255, value + 7), min(255, value + 13), 255))
            draw.line((440, 800, 440, 1550), fill="#ffffff", width=30)
        if name == "translucent":
            draw.rounded_rectangle((388, 669, 1147, 1710), radius=125, outline=(38, 121, 149, 187), width=17)
            draw.line((432, 800, 432, 1560), fill=(247, 255, 249, 220), width=12)
        draw.rounded_rectangle((530, 990, 1005, 1270), radius=36, fill=(33, 35, 47, 255))
        draw.rectangle((604, 1055, 937, 1065), fill="#e4ce9d")
        draw.rectangle((670, 1138, 865, 1160), fill="#e4ce9d")
        draw.rectangle((706, 1190, 830, 1200), fill="#e4ce9d")
        yield name, bottle.resize((width, height), Image.Resampling.LANCZOS), field
    yield "existing-alpha", dark, None


def composite(image, fill):
    return Image.alpha_composite(Image.new("RGBA", image.size, fill), image).convert("RGB")


def tile(canvas, image, x, y, fill):
    canvas.paste(fill, (x, y, x + 226, y + 286))
    image = ImageOps.contain(image.convert("RGBA"), (220, 282))
    canvas.paste(image, (x + (226 - image.width) // 2, y + (286 - image.height) // 2), image)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path, help="Existing owned synthetic bottle PNG")
    parser.add_argument("--backdrop", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True)
    output = args.out_dir
    backdrop = Image.open(args.backdrop).convert("RGBA")
    segmenter = Segmenter(args.model)
    startup = elapsed(STARTED)
    results = []
    sheet = Image.new("RGB", (950, 1872), "#15111c")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=15)
    for x, label in enumerate(("Original", "Alpha mask", "Neutral", "Master v1 backdrop")):
        draw.text((12 + 233 * x, 8), label, "#e5c9ff", font=font)

    for index, (name, ground_truth, field) in enumerate(fixture_images(args.source)):
        row = 28 + index * 305
        draw.text((12, row), name, "#ffffff", font=font)
        source_image = composite(ground_truth, field) if field else ground_truth
        source = output / f"{name}-source.png"
        source_image.save(source)
        tile(sheet, source_image, 12, row + 18, "#b0adb3")
        try:
            result = prepare(source, output / name, segmenter)
        except ValueError as error:
            draw.text((248, row + 24), str(error), "#ffbfcc", font=font)
            results.append({"fixture": name, "status": "failed", "error": str(error)})
            continue
        predicted = Image.open(output / name / "mask.png").convert("L")
        cutout = Image.open(output / name / "cutout.png").convert("RGBA")
        truth = np.asarray(ground_truth.getchannel("A"), dtype=np.float32) / 255
        estimate = np.asarray(predicted, dtype=np.float32) / 255
        before = truth >= .5
        after = estimate >= .5
        results.append({
            "fixture": name, **result,
            "alphaMeanAbsoluteError": round(float(np.abs(truth - estimate).mean()), 5),
            "hardMaskIoU": round(float((before & after).sum() / (before | after).sum()), 5),
            "lostHardForegroundPixels": int((before & ~after).sum()),
        })
        print(name, result["processingMs"], results[-1]["hardMaskIoU"], flush=True)
        tile(sheet, predicted, 245, row + 18, "#15111c")
        tile(sheet, composite(cutout, "#b0adb3"), 478, row + 18, "#b0adb3")
        # Review-only alpha overlay using the actual PARFUMA background.
        # The standalone Sharp CLI supplies final framing, shadow, reflection and constrained WebP encoding.
        studio = backdrop.copy()
        trimmed = cutout.crop(cutout.getbbox())
        trimmed.thumbnail((600, 910), Image.Resampling.LANCZOS)
        studio.alpha_composite(trimmed, ((900 - trimmed.width) // 2, 1030 - trimmed.height))
        tile(sheet, studio, 711, row + 18, "#15111c")

    cold_dir = output / "cold-replay"
    cold_start = time.perf_counter()
    cold = subprocess.run([
        sys.executable, str(Path(__file__).with_name("remove_background.py")), "--approved",
        "--input", str(output / "dark-on-white-source.png"), "--out-dir", str(cold_dir),
        "--model", str(args.model),
    ], check=True, capture_output=True, text=True)
    cold_wall = elapsed(cold_start)
    replay = json.loads(cold.stdout)
    initial = results[0]["output"]
    assert (cold_dir / "cutout.png").read_bytes() == (output / "dark-on-white/cutout.png").read_bytes()
    assert (cold_dir / "mask.png").read_bytes() == (output / "dark-on-white/mask.png").read_bytes()
    assert replay["output"]["sha256"] == initial["sha256"]
    assert replay["output"]["maskSha256"] == initial["maskSha256"]
    sheet.save(output / "comparison.png")
    summary = {
        "syntheticOnly": True, "benchmarkStartupMs": startup, "batchPeakRssMiB": peak_mib(),
        "fixtures": results, "coldReplayWallMs": cold_wall, "coldReplay": replay,
        "repeatability": {"cutoutByteIdentical": True, "maskByteIdentical": True},
    }
    (output / "benchmark.json").write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
