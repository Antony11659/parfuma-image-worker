# Local background removal

This isolated Python step prepares an approved local image for the existing Node.js compositor. It accepts still PNG, JPEG and WebP files up to 20 MiB, 16 megapixels and 6000 px per side. It normalizes EXIF orientation and converts embedded color profiles to sRGB. Untagged source colors are interpreted as sRGB after decoding.

Usable source alpha bypasses inference. The tool considers alpha usable when there is visible content with a fully transparent border. Opaque inputs run a local CPU BiRefNet General Lite session through rembg. The model estimates a soft mask at its working resolution, and rembg returns it at the oriented source dimensions. The preprocessor clears very low opacity values and solidifies very high ones. It retains the remaining soft values and applies only alpha to the original normalized RGB. It rejects empty and edge-touching masks and reports actual output checksums. Review each technically valid result for lost details, halos and embedded background color.

## Install

Run from the worker project with Python 3.13. The pinned package set was validated on macOS arm64. Install Node dependencies with the existing `npm ci` command if needed.

```sh
python3.13 -m venv .venv
.venv/bin/python -m pip install -r preprocess/requirements.txt
mkdir -p models
curl -fL 'https://github.com/ZhengPeng7/BiRefNet/releases/download/v1/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx' \
  -o models/birefnet-general-lite.onnx
curl -fL 'https://raw.githubusercontent.com/ZhengPeng7/BiRefNet/v1/LICENSE' \
  -o models/BiRefNet-LICENSE.txt
printf '%s  %s\n' '5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333' \
  'models/birefnet-general-lite.onnx' | shasum -a 256 -c -
```

See [model.json](model.json) for the exact release file, byte count and checksum. The official v1 release lists the ONNX asset, the v1 repository gives the MIT license, and the author’s BiRefNet Lite model card lists MIT for the weights. The author’s ONNX bytes also match the MD5 published by rembg for this session. Installed rembg 2.0.88 and ONNX Runtime 1.32.0 ship MIT license notices. Inference verifies the SHA-256 before opening the model and uses only the local CPU provider. The CLI does not fetch a missing model.

## Run and review

```sh
.venv/bin/python -B preprocess/remove_background.py \
  --approved --input /path/to/approved-source.jpg --out-dir artifacts/local-cutout
```

Choose a fresh output directory. It receives `cutout.png`, the grayscale alpha preview `mask.png`, and `validation.json`. The CLI emits a nonzero exit code and a diagnostic on failure. Use `--model` to point to the identical pinned model in another local folder and `--threads` to set one to four ONNX intra-op CPU threads. The default is two. If the virtual environment is read-only, point `NUMBA_CACHE_DIR` at a writable private directory before running the CLI. rembg imports a dependency that caches compiled code.

After visual review, pass the transparent PNG to the existing CLI.

```sh
npm run compose -- --input artifacts/local-cutout/cutout.png --approved \
  --output artifacts/local-master.webp --report artifacts/local-master.json
```

The rembg mask can retain a source-colored fringe or remove thin features. Translucent glass can retain the original background color throughout its body. Use reviewed source alpha or a better capture in these cases. The CLI does not recolor edge pixels or infer glass tint hidden by the original background.

## Reproduce the synthetic validation

```sh
.venv/bin/python -B -m unittest discover -s preprocess -v
npm test
out="$(mktemp -d /tmp/parfuma-background.XXXXXX)"
.venv/bin/python -B preprocess/synthetic_benchmark.py \
  --source artifacts/synthetic-source.png --backdrop artifacts/background.png --out-dir "$out/benchmark"
npm run compose -- --input "$out/benchmark/dark-on-white/cutout.png" --approved \
  --output "$out/master.webp" --report "$out/master.json"
```

The benchmark runs five opaque synthetic inputs alongside one existing transparent PNG. It compares the mask with known synthetic ground truth, lays out neutral and studio previews, and repeats the dark fixture in a fresh CLI process to compare cutout and mask bytes. The benchmark’s studio preview uses the Master v1 background and approximates placement. The production-size test WebP is rendered by the existing Sharp compositor including shadow and reflection. Timings and process-wide peak RSS describe this machine and thread setting. Validation used synthetic fixtures only. The translucent fixture failed visual review despite passing technical checks.
