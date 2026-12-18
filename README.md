# FOV Estimation

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![EXIF](https://img.shields.io/badge/EXIF-metadata-blue.svg)](https://exiftool.org/)

Extract **field of view (FOV)** and **diagonal pixel focal length** from image EXIF metadata — a lightweight Node.js tool for recovering camera intrinsics from real-world photos.

Supports JPEG, HEIC, TIFF, PNG, DNG, CR2, NEF, ARW, and more — powered by [exiftool-vendored](https://github.com/photostructure/exiftool-vendored.js).

## Why

Many computer vision and photography workflows need camera intrinsics (focal length, FOV), but consumer photos only expose them indirectly through EXIF tags. This tool extracts them in a single call, with correct handling of:

- **Cropped sensors** — converts focal length to a 35mm-equivalent using the unrounded scale factor
- **Close-focus subjects** — optional thin-lens correction for finite subject distances
- **Rotated images** — HFOV / VFOV follow the image as displayed
- **Any aspect ratio** — angles and pixel focal length describe the same camera for 3:2, 4:3, …
- **ExifTool parity, and beyond** — computes the same FOV value ExifTool reports, including for images where ExifTool reports none
- **Diverse formats** — JPEG, HEIC, TIFF, PNG, and major RAW formats (DNG, CR2, NEF, ARW, …)

Useful for **photogrammetry**, **Structure-from-Motion (SfM)** pipelines, **lens distortion correction**, **camera calibration** from consumer photos, and any computer vision task that needs camera intrinsics from real-world images.

## Requirements

- Node.js 22 or higher

## Install

Clone the repository and install dependencies:

```bash
git clone https://github.com/netjerikh/exif-fov-estimation.git
cd exif-fov-estimation
npm install
```

## Usage

### Single image

```bash
node src/index.js <image-path>
```

```
┌─────────────────────────────────────────────────┐
│           FOV Estimation Results                │
├─────────────────────────────────────────────────┤
│  File:               photo.jpg
│  Raw dimensions:     6000 × 4000 px
│  Orientation:        1
│  Visual dimensions:  6000 × 4000 px
│  Focal length:       90.00 mm
│  Focal length (35mm):90.00 mm
│  35mm source:        FocalLengthIn35mmFormat
│  Scale Factor:       1.00
├─────────────────────────────────────────────────┤
│  f_pixel (diagonal): 15000.00 px
├─────────────────────────────────────────────────┤
│  HFOV:               22.62°
│  VFOV:               15.19°
│  DFOV:               27.03°
│  ExifTool FOV:       22.62°
└─────────────────────────────────────────────────┘
```

### Batch (all images in `assets/`)

```bash
node src/batch.js
```

Exits with status 1 if any file could not be analysed.

### Programmatic

```js
import { analyze } from "./src/index.js";

// FOV at infinity (default)
const result = await analyze("photo.jpg");
console.log(result.fPixelDiagonal); // focal length in pixels
console.log(result.hfov);           // horizontal FOV in degrees
console.log(result.exifToolFov);    // the FOV as ExifTool computes it

// With close-focus correction (accounts for finite subject distance)
const corrected = await analyze("photo.jpg", { applyCloseFocusCorrection: true });
```

Importing the module never runs the CLI.

## Computed metrics

| Metric | Formula | Description |
|---|---|---|
| **f_pixel** | `(f₃₅ / 43.266) × √(W² + H²)` | Diagonal pixel focal length |
| **HFOV** | `2 × atan(W / (2 × f_pixel))` | Horizontal field of view (degrees) |
| **VFOV** | `2 × atan(H / (2 × f_pixel))` | Vertical field of view (degrees) |
| **DFOV** | `2 × atan(√(W² + H²) / (2 × f_pixel))` | Diagonal field of view (degrees) |
| **ExifTool FOV** | `2 × atan(36 / (2 × f₃₅ × correction))` | The value of ExifTool's `FOV` tag (degrees) |

Where `W` × `H` are the image's pixel dimensions as displayed, and `f₃₅` is the 35mm-equivalent focal length.

The 35mm-equivalent focal length is treated as a *diagonal* equivalence, which is how ExifTool defines its scale factor: the image diagonal corresponds to the 43.266 mm diagonal of a 36 × 24 mm frame. `f_pixel`, HFOV, VFOV and DFOV all follow from that, so they describe one pinhole camera whatever the aspect ratio. For a 3:2 image HFOV and VFOV equal the familiar `2 × atan(36 / (2 × f₃₅))` and `2 × atan(24 / (2 × f₃₅))`; for a 4:3 image they do not, because a 4:3 frame is not 36 × 24 mm.

### Where `f₃₅` comes from

In order of preference, reported as `focalLengthIn35mmSource`:

1. `FocalLengthIn35mmFormat` — the EXIF tag
2. `ScaleFactor35efl` — `FocalLength × ScaleFactor35efl`, ExifTool's computed scale factor
3. `FocalPlaneResolution` — sensor size derived from the focal-plane resolution tags (if only one axis is tagged, the other is inferred from the image's aspect ratio)

All tags are read as unrounded numeric values (e.g. a scale factor of 1.534, not the 1.5 ExifTool prints).

Sources 2 and 3 are estimates and only as good as the camera's metadata. For example a Canon EOS 5DS, a full-frame body, records focal-plane tags describing a 36.83 mm wide sensor, so ExifTool's scale factor is 0.978 and a 100 mm lens is reported as 97.8 mm. This tool follows ExifTool.

`digitalZoomRatio` is returned for information but not applied: the tags above are used as reported, and multiplying by the zoom ratio as well would risk counting the zoom twice.

### ExifTool FOV

`exifToolFov` reproduces ExifTool's `Composite:FOV` tag: a single angle, for the long image dimension. It is computed here with ExifTool's formula rather than read from ExifTool, so it is also available where ExifTool reports no FOV at all. ExifTool needs both a `FocalLength` tag and a scale factor; here a 35mm-equivalent focal length from any of the sources above is enough, so an image with only `FocalLengthIn35mmFormat` still gets a value.

It differs from HFOV / VFOV in two ways:

- It always uses the 36 mm side of the full-frame model, whatever the image's aspect ratio. For a 4:3 phone photo it is therefore wider than the long-side angle above (by 1–2° in typical cases).
- It applies the close-focus correction whenever the image has a `FocusDistance` tag, regardless of `applyCloseFocusCorrection`.

For a 3:2 image with no focus distance it equals the larger of HFOV and VFOV.

### Close-focus correction

When `applyCloseFocusCorrection` is enabled, the effective focal length is adjusted using the thin-lens equation:

```
correction = 1 + focalLength / (focusDistance × 1000 − focalLength)
```

This accounts for the fact that at finite subject distances the effective focal length increases, slightly narrowing the FOV. The correction is applied to the effective focal length, so `fPixelDiagonal`, HFOV, VFOV and DFOV all change together; `focalLengthIn35mm` stays at its at-infinity value and the factor used is returned as `closeFocusCorrection`. The focus distance is read from EXIF tags (`FocusDistance`, `SubjectDistance`, or `ApproximateFocusDistance`). When disabled (default), these are computed at infinity — the standard convention for photography and computer vision.

## Orientation handling

EXIF orientations 5–8 (90°/270° rotations) swap the visual width and height:

- **HFOV / VFOV** are computed from the visual dimensions, so HFOV is always the angle across the image as displayed
- **f_pixel (diagonal)** is unchanged — the diagonal is rotation-invariant

## Tests

```bash
npm test
```

## License

Released under the [MIT License](LICENSE).
