/**
 * FOV and focal-length computation.
 *
 * The 35 mm-equivalent focal length is interpreted as a *diagonal* equivalence
 * (the same convention ExifTool's ScaleFactor35efl uses): the image diagonal
 * maps onto the 43.266 mm diagonal of a 36 × 24 mm full-frame sensor.  One
 * pixel focal length is derived from that, and HFOV / VFOV / DFOV all come
 * from it and the image's pixel dimensions, so every returned value describes
 * the same pinhole camera whatever the aspect ratio.
 *
 * ExifTool's Composite:FOV value is reproduced separately by
 * computeExifToolFov().
 *
 * All FOV formulas assume a rectilinear (non-fisheye) lens and square pixels.
 */

// ── Constants ─────────────────────────────────────────────────────────────────
const SENSOR_WIDTH_35MM = 36; // mm
const SENSOR_HEIGHT_35MM = 24; // mm
const SENSOR_DIAG_35MM = Math.sqrt(
    SENSOR_WIDTH_35MM ** 2 + SENSOR_HEIGHT_35MM ** 2
); // ≈ 43.266 mm

// Focal-plane resolution-unit multipliers (EXIF spec + common extensions)
const FOCAL_PLANE_UNIT_MM = {
    // Unit 1 ("no unit") is intentionally omitted — cannot be converted to mm
    2: 25.4,   // inch → mm
    3: 10,     // cm   → mm
    4: 1,      // mm   → mm
    5: 0.001,  // µm   → mm
};

/**
 * Resolve the mm-per-unit multiplier from the FocalPlaneResolutionUnit tag.
 * Returns null if the unit is 1 ("no absolute unit") or unrecognised.
 */
function focalPlaneUnitMul(unitTag) {
    if (unitTag === 1) return null; // no absolute unit
    return FOCAL_PLANE_UNIT_MM[unitTag] ?? FOCAL_PLANE_UNIT_MM[2]; // default inch
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function rad2deg(r) {
    return (r * 180) / Math.PI;
}

/**
 * Compute the close-focus correction factor.
 *
 * When the subject is at a finite distance, the effective focal length
 * increases according to the thin-lens equation, slightly narrowing the FOV.
 * At infinity the correction is 1.0 (no change).
 *
 * @param {number} focalLengthMm  – focal length in mm
 * @param {number|null} focusDistM – focus/subject distance in metres (null = infinity)
 * @returns {number} correction multiplier (≥ 1.0)
 */
export function closeFocusCorrectionFactor(focalLengthMm, focusDistM) {
    if (!focalLengthMm || !focusDistM || focusDistM <= 0) return 1;
    const d = 1000 * focusDistM - focalLengthMm; // image-side distance in mm
    if (d <= 0) return 1;
    return 1 + focalLengthMm / d;
}

/**
 * Swap width and height when the EXIF Orientation tag indicates a 90° or 270°
 * rotation (values 5, 6, 7, 8).
 *
 * This is necessary because the stored pixel dimensions reflect the raw sensor
 * readout, but the *visual* width/height are transposed for portrait shots.
 *
 * NOTE: The diagonal length is invariant under rotation, so f_pixel (diagonal)
 * does not change — only HFOV and VFOV are affected.
 */
export function adjustForOrientation(width, height, orientation) {
    const rotated = orientation >= 5 && orientation <= 8;
    return rotated ? { width: height, height: width } : { width, height };
}

// ── 35 mm-equivalent focal length resolution ─────────────────────────────────

/**
 * Attempt to derive f_35mm from focal-plane resolution tags.
 * These tags describe how many resolution-units fit across the sensor, letting
 * us back-calculate the physical sensor dimensions.
 *
 * The crop factor is always the ratio of diagonals, matching how the
 * 35 mm-equivalent focal length is interpreted everywhere else.
 *
 * @returns {number|null} f_35mm in mm, or null if insufficient data
 */
function f35mmFromFocalPlane(meta) {
    const { focalLength } = meta;
    if (!focalLength) return null;

    const sensor = computeActualSensorDimensions(meta);
    if (!sensor) return null;

    const sensorDiag = Math.sqrt(
        sensor.sensorWidth ** 2 + sensor.sensorHeight ** 2
    );

    return focalLength * (SENSOR_DIAG_35MM / sensorDiag);
}

/**
 * Resolve the 35 mm-equivalent focal length from available metadata, and
 * report which metadata it came from.
 *
 * Priority:
 *   1. Direct `FocalLengthIn35mmFormat` tag
 *   2. `FocalLength × ScaleFactor35efl`  (ExifTool-computed, non-standard EXIF)
 *   3. Focal-plane resolution fallback
 *
 * Sources 2 and 3 are estimates of the sensor size.  They reproduce ExifTool
 * but are only as good as the camera's focal-plane tags (e.g. a Canon EOS 5DS
 * reports a 36.83 mm wide sensor, giving a scale factor of 0.978 on a
 * full-frame body), which is why the source is returned alongside the value.
 *
 * @returns {{ f35mm: number, source: "FocalLengthIn35mmFormat" | "ScaleFactor35efl" | "FocalPlaneResolution" }}
 */
export function resolveF35mm(meta) {
    // 1. Direct tag
    if (meta.focalLengthIn35mm) {
        return { f35mm: meta.focalLengthIn35mm, source: "FocalLengthIn35mmFormat" };
    }

    // 2. Scale factor (ExifTool-computed composite tag — not a native EXIF field)
    if (meta.focalLength && meta.scaleFactor35efl) {
        return {
            f35mm: meta.focalLength * meta.scaleFactor35efl,
            source: "ScaleFactor35efl",
        };
    }

    // 3. Focal-plane resolution fallback
    const fromPlane = f35mmFromFocalPlane(meta);
    if (fromPlane !== null) {
        return { f35mm: fromPlane, source: "FocalPlaneResolution" };
    }

    throw new Error(
        "Cannot determine 35 mm-equivalent focal length. " +
        "The image must contain either FocalLengthIn35mmFormat, " +
        "FocalLength + ScaleFactor35efl, or FocalLength + FocalPlaneResolution tags. " +
        "FocalPlaneResolutionUnit must not be 1 (no-unit)."
    );
}

/**
 * Resolve the 35 mm-equivalent focal length (value only).
 * @see resolveF35mm
 */
export function getF35mm(meta) {
    return resolveF35mm(meta).f35mm;
}

// ── FOV computation ──────────────────────────────────────────────────────────

/**
 * Compute horizontal, vertical, and diagonal field of view in degrees from the
 * pixel focal length and the image's pixel dimensions.
 *
 * Pass the *visual* (post-orientation) width and height so that hfov is the
 * angle across the image as displayed.
 *
 * @param {number} fPixel – focal length in pixels
 * @param {number} width  – visual image width in pixels
 * @param {number} height – visual image height in pixels
 * @returns {{ hfov: number, vfov: number, dfov: number }}
 */
export function computeFov(fPixel, width, height) {
    for (const [name, value] of Object.entries({ fPixel, width, height })) {
        if (!(Number.isFinite(value) && value > 0)) {
            throw new TypeError(
                `computeFov(fPixel, width, height): ${name} must be a positive number, got ${value}`
            );
        }
    }

    const angle = (extent) => rad2deg(2 * Math.atan(extent / (2 * fPixel)));
    return {
        hfov: angle(width),
        vfov: angle(height),
        dfov: angle(Math.sqrt(width ** 2 + height ** 2)),
    };
}

/**
 * Compute the FOV ExifTool reports in its Composite:FOV tag (first value, in
 * degrees), using ExifTool's formula.
 *
 * ExifTool reports a single angle, "calculated for the long image dimension":
 * it always uses the 36 mm side of the full-frame model whatever the image's
 * aspect ratio, and applies the close-focus correction whenever FocusDistance
 * is present.  It therefore differs from hfov / vfov for non-3:2 images and
 * for images that carry a focus distance.
 *
 * Because it is computed here rather than read from ExifTool, it is also
 * available for images where ExifTool reports no FOV at all (ExifTool needs
 * both FocalLength and a scale factor; a 35 mm-equivalent focal length from
 * any source is enough here).
 *
 * @param {number} f35mm – 35 mm-equivalent focal length at infinity (mm)
 * @param {number|null} focalLengthMm – actual focal length (mm)
 * @param {number|null} focusDistM – ExifTool's FocusDistance tag (metres)
 * @returns {number} FOV in degrees
 */
export function computeExifToolFov(f35mm, focalLengthMm, focusDistM) {
    const corr = closeFocusCorrectionFactor(focalLengthMm, focusDistM);
    return rad2deg(2 * Math.atan(SENSOR_WIDTH_35MM / (2 * f35mm * corr)));
}

// ── Sensor dimensions (private, used by f35mmFromFocalPlane) ─────────────────

/**
 * Derive physical sensor dimensions (mm) from focal plane resolution EXIF tags.
 *
 * When only one axis has a resolution tag, the other dimension is inferred
 * from the image's aspect ratio (square pixels).
 * @private
 */
function computeActualSensorDimensions(meta) {
    const { focalPlaneXRes, focalPlaneYRes, focalPlaneUnit, width, height } = meta;

    if (!width || !height) return null;

    const unitMul = focalPlaneUnitMul(focalPlaneUnit);
    if (unitMul === null) return null;

    let sensorWidth = null;
    let sensorHeight = null;

    if (focalPlaneXRes) {
        sensorWidth = (width / focalPlaneXRes) * unitMul;
    }

    if (focalPlaneYRes) {
        sensorHeight = (height / focalPlaneYRes) * unitMul;
    }

    if (sensorWidth === null && sensorHeight === null) return null;

    if (sensorHeight === null) sensorHeight = (sensorWidth * height) / width;
    if (sensorWidth === null) sensorWidth = (sensorHeight * width) / height;

    return { sensorWidth, sensorHeight };
}

// ── Diagonal pixel focal length ──────────────────────────────────────────────

/**
 * Compute the diagonal focal length in pixel units.
 *
 * This is the metric used by SfM / SLAM / camera-calibration pipelines and
 * represents how many pixels correspond to one radian of view along the
 * image diagonal.
 *
 * Formula:  f_pixel = (f_35mm / 43.266) × √(W² + H²)
 *
 * @param {number} f35mm  – 35 mm-equivalent focal length (mm)
 * @param {number} width  – image width in pixels (visual, post-orientation)
 * @param {number} height – image height in pixels (visual, post-orientation)
 * @returns {number} focal length in pixels (diagonal)
 */
export function computeDiagonalPixelFocalLength(f35mm, width, height) {
    const diagPixels = Math.sqrt(width ** 2 + height ** 2);
    return (f35mm / SENSOR_DIAG_35MM) * diagPixels;
}

// ── Full metric computation ──────────────────────────────────────────────────

/**
 * Compute every FOV / focal-length metric from extracted metadata.
 *
 * Pure function (no I/O): this is the whole of analyze() apart from reading
 * the file.
 *
 * When `applyCloseFocusCorrection` is set, the correction is applied to the
 * effective focal length, so fPixelDiagonal, hfov, vfov and dfov all move
 * together.  `focalLengthIn35mm` always stays the at-infinity value.
 *
 * `exifToolFov` is the FOV as ExifTool computes it (see computeExifToolFov).
 * It follows ExifTool's conventions, not the options given here, and is
 * available even for images where ExifTool itself reports no FOV.
 *
 * `digitalZoomRatio` is passed through for information only.  It is not
 * applied: FocalLengthIn35mmFormat and ExifTool's ScaleFactor35efl are used
 * as reported, and multiplying by the zoom ratio as well would risk counting
 * the zoom twice.
 *
 * @param {object} meta – metadata as returned by extractExif()
 * @param {{ applyCloseFocusCorrection?: boolean }} [options]
 * @returns {object} result object with all computed values
 */
export function computeMetrics(meta, { applyCloseFocusCorrection = false } = {}) {
    const { f35mm, source } = resolveF35mm(meta);

    // Raw pixel dimensions (as stored in the file)
    const rawWidth = meta.width;
    const rawHeight = meta.height;

    // Visual dimensions after correcting for EXIF orientation
    const { width, height } = adjustForOrientation(
        rawWidth,
        rawHeight,
        meta.orientation
    );

    // Close-focus correction: when subject is at finite distance the
    // effective focal length increases, narrowing the FOV (thin-lens eq).
    const corr = applyCloseFocusCorrection
        ? closeFocusCorrectionFactor(meta.focalLength, meta.focusDistance)
        : 1;

    // One effective focal length drives the pixel focal length and all angles.
    const fPixel = computeDiagonalPixelFocalLength(f35mm * corr, width, height);
    const { hfov, vfov, dfov } = computeFov(fPixel, width, height);

    const exifToolFov = computeExifToolFov(
        f35mm,
        meta.focalLength,
        meta.exifToolFocusDistance
    );

    return {
        rawWidth,
        rawHeight,
        visualWidth: width,
        visualHeight: height,
        orientation: meta.orientation,
        focalLength: meta.focalLength,
        focalLengthIn35mm: f35mm,
        focalLengthIn35mmSource: source,
        scaleFactor35efl: meta.scaleFactor35efl,
        digitalZoomRatio: meta.digitalZoomRatio,
        fPixelDiagonal: fPixel,
        hfov,
        vfov,
        dfov,
        exifToolFov,
        focusDistance: meta.focusDistance,
        closeFocusCorrection: corr,
    };
}
