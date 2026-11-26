# PARFUMA Image Worker

A standalone Node.js CLI for composing an explicitly supplied, approved transparent PNG onto PARFUMA's local studio backdrop. It uses Sharp and reads and writes local files.

## Requirements

Node.js 22 or newer and npm. The lockfile pins Sharp and its platform packages. Local validation used Node.js 23.10.0 on macOS arm64.

## Reproduce the local validation

From the project directory, run:

```sh
npm ci
out="$(mktemp -d /tmp/parfuma-composition.XXXXXX)"
npm run background -- --output "$out/background.png"
npm run fixture -- "$out/synthetic-source.png"
npm run compose -- --input "$out/synthetic-source.png" --approved \
  --output "$out/synthetic-master.webp" --report "$out/validation.json"
npm run compose -- --input "$out/synthetic-source.png" --approved \
  --output "$out/repeat.webp" --report "$out/repeat.json"
cmp "$out/synthetic-master.webp" "$out/repeat.webp"
npm test
printf '%s\n' "$out"
```

The fixture is an original, artificial bottle drawn for this test. The render is deterministic for the same source bytes, preset, framing, and pinned runtime. Compare WebP checksums across runs of the same environment. The JSON report includes timing and peak RSS, which vary between runs.

## Compose an approved reference

```sh
npm run compose -- --input /path/to/owner-approved-transparent.png --approved \
  --output /path/to/candidate.webp --report /path/to/validation.json \
  --framing standard
```

Use `--framing broad` for a slightly shorter fit and higher baseline. Use `--preset /path/to/preset.json` to load a complete versioned preset for either command. Clone [parfuma-master-v1.json](presets/parfuma-master-v1.json) when experimenting. The preset configures the background, halo, floor, framing, shadow, reflection, and WebP encoder. Both commands create parent directories and require fresh output paths.

The input must be a single transparent PNG with a fully transparent border around the visible silhouette, up to 20 MiB, 16 megapixels, and 6000 pixels per side. It should contain only the intended product, including the cap and base, with no background or baked-in shadow outside the bottle. The worker trims fully transparent margins, preserves the source aspect ratio, normalizes to sRGB, and composites the product over an opaque backdrop. Opaque or edge-touching input is rejected. Source quality and authenticity still require visual inspection.

The output is an opaque 900 × 1200 lossy WebP. The encoder tries a bounded descending quality range and accepts the first result between 80,000 and 200,000 bytes inclusive. If none fits, the command exits with an error and reports the measured size range. It does not add padding or noise. The validation JSON records source, preset, and output SHA-256 checksums, crop and placement, codec settings, processing time, and process-wide peak RSS in KiB.

## Layout

- `src/cli.js` handles file inputs and outputs.
- `src/compositor.js` validates and places the PNG, composites the layers, and validates the encoded candidate.
- `src/studio.js` renders the backdrop, reflection, and contact shadow.
- `src/preset.js` loads and validates the style preset.
- `test/` contains the synthetic fixture generator and automated validation.

## Local background removal

See [preprocessing setup and usage](preprocess/README.md) for the isolated Python step and synthetic benchmark.
