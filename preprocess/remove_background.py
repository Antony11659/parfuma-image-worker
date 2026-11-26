"""Local, CPU-only alpha preparation for parfuma-image-worker."""
import time

STARTED = time.perf_counter()

import argparse
import hashlib
import io
import json
import platform
import resource
import shutil
import stat
import sys
from importlib.metadata import version
from pathlib import Path

from PIL import Image, ImageCms, ImageOps, PngImagePlugin

MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 16_000_000
MAX_SIDE = 6000
MODEL = json.loads(Path(__file__).with_name("model.json").read_text())
DEFAULT_MODEL = Path(__file__).resolve().parent.parent / "models" / MODEL["file"]


def elapsed(start):
    return round((time.perf_counter() - start) * 1000, 2)


def peak_mib():
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(rss / (1024 ** 2 if sys.platform == "darwin" else 1024), 2)


def read_source(path):
    if not stat.S_ISREG(path.stat().st_mode):
        raise ValueError("Input must be a regular local file.")
    with path.open("rb") as file:
        data = file.read(MAX_BYTES + 1)
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("Input must be between 1 byte and 20 MiB.")
    with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as source:
        if getattr(source, "n_frames", 1) != 1:
            raise ValueError("Animated and multi-frame images are unsupported.")
        if max(source.size) > MAX_SIDE or source.width * source.height > MAX_PIXELS:
            raise ValueError("Input exceeds 6000 px per side or 16 megapixels.")
        metadata = {
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "format": source.format, "width": source.width, "height": source.height,
            "exifOrientation": source.getexif().get(274, 1),
        }
        if source.format == "PNG":
            with Image.open(io.BytesIO(data), formats=["PNG"]) as png:
                png.verify()
        source.load()  # Require a successful pixel decode before normalization or segmentation.
        oriented = ImageOps.exif_transpose(source)
        alpha = oriented.convert("RGBA").getchannel("A")
        profile = oriented.info.get("icc_profile")
        if profile:
            original = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            color = oriented if oriented.mode in ("CMYK", "L", "RGB", "LAB") else oriented.convert(
                "L" if oriented.mode == "LA" else "RGB"
            )
            rgb = ImageCms.profileToProfile(color, original, ImageCms.createProfile("sRGB"), outputMode="RGB")
        else:
            rgb = oriented.convert("RGB")
        return rgb, alpha, metadata


def check_alpha(alpha, segmented):
    bounds = alpha.getbbox()
    if bounds is None:
        raise ValueError("Alpha contains no visible foreground.")
    left, top, right, bottom = bounds
    if left == 0 or top == 0 or right == alpha.width or bottom == alpha.height:
        raise ValueError("Foreground alpha touches an image edge. Supply a source with more margin or a reviewed matte.")
    histogram = alpha.histogram()
    area = alpha.width * alpha.height
    if segmented and sum(histogram[128:]) < max(1, area // 1000):
        raise ValueError("Segmentation produced too little confident foreground.")
    return {
        "bounds": list(bounds), "boundsConvention": "left, top, right-exclusive, bottom-exclusive",
        "transparentFraction": round(histogram[0] / area, 6),
        "softAlphaFraction": round(sum(histogram[1:255]) / area, 6),
        "edgeClear": True,
    }


class Segmenter:
    def __init__(self, path=DEFAULT_MODEL, threads=2):
        self.path = path
        self.threads = threads
        self.session = None
        self.import_ms = 0
        self.verify_ms = 0
        self.load_ms = 0

    def predict(self, image):
        reused = self.session is not None
        if not reused:
            self.load()
        start = time.perf_counter()
        mask, = self.session.predict(image)
        inference_ms = elapsed(start)
        if mask.mode != "L" or mask.size != image.size:
            raise ValueError("Unexpected segmentation mask format or dimensions.")
        # Clear low-confidence speckles and solidify confident interiors. Retain soft edge values.
        alpha = mask.point([0 if value <= 12 else 255 if value >= 250 else value for value in range(256)])
        return alpha, {
            "id": MODEL["id"], "sha256": MODEL["sha256"], "bytes": MODEL["bytes"],
            "provider": "CPUExecutionProvider", "threads": self.threads, "sessionReused": reused,
            "dependencyImportMs": 0 if reused else self.import_ms,
            "checksumVerificationMs": 0 if reused else self.verify_ms,
            "sessionLoadMs": 0 if reused else self.load_ms, "inferenceMs": inference_ms,
            "rembg": version("rembg"), "onnxruntime": version("onnxruntime"),
        }

    def load(self):
        start = time.perf_counter()
        if not self.path.is_file():
            raise ValueError("Pinned model is missing. Follow the checkpoint download instructions.")
        if self.path.stat().st_size != MODEL["bytes"]:
            raise ValueError("Model byte count does not match the pinned checkpoint.")
        with self.path.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        if digest != MODEL["sha256"]:
            raise ValueError("Model SHA-256 does not match the pinned checkpoint.")
        self.verify_ms = elapsed(start)
        start = time.perf_counter()
        import onnxruntime as ort
        ort.disable_telemetry_events()
        from rembg.sessions.birefnet_general_lite import BiRefNetSessionGeneralLite
        self.import_ms = elapsed(start)

        class LocalSession(BiRefNetSessionGeneralLite):
            @classmethod
            def download_models(cls, *args, **kwargs):
                return str(kwargs["verified_path"])

        options = ort.SessionOptions()
        options.intra_op_num_threads = self.threads
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        start = time.perf_counter()
        self.session = LocalSession(
            MODEL["id"], options, providers=["CPUExecutionProvider"], verified_path=self.path,
        )
        self.load_ms = elapsed(start)
        if self.session.inner_session.get_providers() != ["CPUExecutionProvider"]:
            raise ValueError("Model did not load with the pinned CPU execution provider.")


def prepare(source, out, segmenter):
    start = time.perf_counter()
    if out.exists() or out.is_symlink():
        raise ValueError("Output directory already exists. Use a fresh path.")
    rgb, alpha, source_info = read_source(source)
    segmented = alpha.getextrema() == (255, 255)
    model_info = None
    if segmented:
        alpha, model_info = segmenter.predict(rgb)
    alpha_info = check_alpha(alpha, segmented)
    rgba = rgb.copy()
    rgba.putalpha(alpha)
    rgba.info.clear()
    srgb = PngImagePlugin.PngInfo()
    srgb.add(b"sRGB", b"\x00")

    out.mkdir(parents=True, exist_ok=False)
    try:
        output = out / "cutout.png"
        mask = out / "mask.png"
        rgba.save(output, pnginfo=srgb)
        if output.stat().st_size > MAX_BYTES:
            raise ValueError("Cutout PNG exceeds the compositor’s 20 MiB input limit.")
        alpha.save(mask)
        with output.open("rb") as file:
            output_hash = hashlib.file_digest(file, "sha256").hexdigest()
        with mask.open("rb") as file:
            mask_hash = hashlib.file_digest(file, "sha256").hexdigest()
        report = {
            "status": "technical-validation-passed",
            "method": "segmented" if segmented else "existing-alpha",
            "source": source_info,
            "model": model_info,
            "alpha": alpha_info,
            "output": {
                "format": "PNG", "width": rgba.width, "height": rgba.height, "mode": "RGBA",
                "sha256": output_hash, "bytes": output.stat().st_size, "maskSha256": mask_hash,
            },
            "processingMs": elapsed(start), "processPeakRssMiB": peak_mib(),
            "visualReviewRequired": True,
            "runtime": {"platform": platform.system(), "arch": platform.machine(),
                        "python": platform.python_version(), "pillow": version("Pillow")},
        }
        (out / "validation.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        return report
    except BaseException:
        shutil.rmtree(out)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--approved", action="store_true", help="Confirm the local input is approved for processing.")
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    parser.add_argument("--threads", type=int, choices=range(1, 5), default=2)
    args = parser.parse_args()
    if not args.approved:
        parser.error("--approved is required.")
    startup = elapsed(STARTED)
    try:
        report = prepare(args.input, args.out_dir, Segmenter(args.model, args.threads))
    except Exception as error:
        print(json.dumps({"status": "failed", "error": str(error), "elapsedMs": elapsed(STARTED)}), file=sys.stderr)
        return 1
    print(json.dumps({"startupMs": startup, **report}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
