import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    adjustForOrientation,
    computeFov,
    computeExifToolFov,
    computeDiagonalPixelFocalLength,
    computeMetrics,
    closeFocusCorrectionFactor,
    getF35mm,
    resolveF35mm,
} from "../src/compute.js";

/**
 * Helper: assert a value is within ±tolerance of expected.
 */
function assertClose(actual, expected, tolerance, label) {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: expected ~${expected} ±${tolerance}, got ${actual}`
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Metadata recorded from real photographs (numeric ExifTool values), together
// with the FOV ExifTool itself reports for each file.  ExifTool converts to
// degrees with 3.14159 rather than π, hence the 1e-3° tolerance.
// ─────────────────────────────────────────────────────────────────────────────

const EXIFTOOL_FOV_TOLERANCE = 1e-3;

// iPhone 14 Plus front camera, 4:3, stored landscape with a rotated orientation
const IPHONE_HEIC = {
    width: 3088,
    height: 2316,
    orientation: 5,
    focalLength: 2.69,
    focalLengthIn35mm: 30,
    scaleFactor35efl: 11.1524163568773,
};
// The same photo exported as a JPEG: pixels already rotated, orientation 1
const IPHONE_JPG = { ...IPHONE_HEIC, width: 2316, height: 3088, orientation: 1 };
const IPHONE_EXIFTOOL_FOV = 61.9275653721239;

// iPhone 13 Pro ultra-wide, 4:3
const IPHONE_ULTRAWIDE = {
    width: 4032,
    height: 3024,
    orientation: 6,
    focalLength: 1.57,
    focalLengthIn35mm: 14,
    scaleFactor35efl: 8.9171974522293,
    digitalZoomRatio: 1.007328448,
};
const IPHONE_ULTRAWIDE_EXIFTOOL_FOV = 104.250120754114;

// Canon EOS 5DS + 100 mm: no FocalLengthIn35mmFormat, scale factor from ExifTool
const CANON_5DS = {
    width: 8688,
    height: 5792,
    orientation: 1,
    focalLength: 100,
    focalLengthIn35mm: null,
    scaleFactor35efl: 0.977982537713946,
    focalPlaneXRes: 5991.724138,
    focalPlaneYRes: 6002.072539,
    focalPlaneUnit: 2,
};
const CANON_5DS_EXIFTOOL_FOV = 20.8574388130253;

// Nikon D750 + 100 mm, portrait, with a focus distance
const NIKON_D750 = {
    width: 6016,
    height: 4016,
    orientation: 8,
    focalLength: 100,
    focalLengthIn35mm: 100,
    scaleFactor35efl: 1,
    focusDistance: 1.18850222743702,
    exifToolFocusDistance: 1.18850222743702,
};
const NIKON_D750_EXIFTOOL_FOV = 18.7225976738635;

// ─────────────────────────────────────────────────────────────────────────────
// Unit tests for pure computation functions
// ─────────────────────────────────────────────────────────────────────────────

describe("adjustForOrientation", () => {
    it("should not swap for orientations 1–4", () => {
        for (const o of [1, 2, 3, 4]) {
            const { width, height } = adjustForOrientation(4000, 3000, o);
            assert.equal(width, 4000);
            assert.equal(height, 3000);
        }
    });

    it("should swap width/height for orientations 5–8", () => {
        for (const o of [5, 6, 7, 8]) {
            const { width, height } = adjustForOrientation(4000, 3000, o);
            assert.equal(width, 3000);
            assert.equal(height, 4000);
        }
    });
});

describe("resolveF35mm / getF35mm", () => {
    const plane = { focalPlaneXRes: 6000 / 36, focalPlaneYRes: 4000 / 24, focalPlaneUnit: 4 };

    it("prefers FocalLengthIn35mmFormat over everything else", () => {
        const meta = {
            width: 6000, height: 4000,
            focalLength: 50, focalLengthIn35mm: 75, scaleFactor35efl: 2, ...plane,
        };
        assert.deepEqual(resolveF35mm(meta), { f35mm: 75, source: "FocalLengthIn35mmFormat" });
        assert.equal(getF35mm(meta), 75);
    });

    it("falls back to FocalLength × ScaleFactor35efl", () => {
        const meta = { width: 6000, height: 4000, focalLength: 50, scaleFactor35efl: 2, ...plane };
        assert.deepEqual(resolveF35mm(meta), { f35mm: 100, source: "ScaleFactor35efl" });
    });

    it("uses the scale factor unrounded", () => {
        const { f35mm, source } = resolveF35mm(CANON_5DS);
        assert.equal(source, "ScaleFactor35efl");
        assertClose(f35mm, 97.7982537713946, 1e-9, "Canon 5DS f35");
    });

    it("falls back to focal-plane resolution last", () => {
        const meta = { width: 6000, height: 4000, focalLength: 50, ...plane };
        const { f35mm, source } = resolveF35mm(meta);
        assert.equal(source, "FocalPlaneResolution");
        assertClose(f35mm, 50, 1e-9, "full-frame sensor from focal plane");
    });

    it("focal-plane fallback agrees with ExifTool's scale factor", () => {
        const { scaleFactor35efl, ...withoutScale } = CANON_5DS;
        assertClose(
            getF35mm(withoutScale),
            CANON_5DS.focalLength * scaleFactor35efl,
            1e-3,
            "Canon 5DS f35 from focal plane"
        );
    });

    it("throws when nothing usable is present", () => {
        assert.throws(() => getF35mm({ width: 6000, height: 4000 }), /Cannot determine/);
        assert.throws(
            () => getF35mm({ width: 6000, height: 4000, focalLength: 50 }),
            /Cannot determine/
        );
    });
});

describe("focal-plane resolution units", () => {
    // A 36 × 24 mm sensor at 6000 × 4000 px, expressed in each unit.
    const meta = (unit, mmPerUnit) => ({
        width: 6000,
        height: 4000,
        focalLength: 50,
        focalPlaneXRes: 6000 / (36 / mmPerUnit),
        focalPlaneYRes: 4000 / (24 / mmPerUnit),
        focalPlaneUnit: unit,
    });

    for (const [name, unit, mmPerUnit] of [
        ["inches (2)", 2, 25.4],
        ["centimetres (3)", 3, 10],
        ["millimetres (4)", 4, 1],
        ["micrometres (5)", 5, 0.001],
    ]) {
        it(`converts ${name}`, () => {
            assertClose(getF35mm(meta(unit, mmPerUnit)), 50, 1e-9, name);
        });
    }

    it("assumes inches when the unit tag is missing", () => {
        assertClose(getF35mm(meta(null, 25.4)), 50, 1e-9, "missing unit");
    });

    it("refuses unit 1 (no absolute unit)", () => {
        assert.throws(() => getF35mm(meta(1, 25.4)), /Cannot determine/);
    });
});

describe("focal-plane resolution on a single axis", () => {
    // A 4:3 sensor, 8 × 6 mm at 4000 × 3000 px (500 px/mm, square pixels).
    const both = {
        width: 4000,
        height: 3000,
        focalLength: 6,
        focalPlaneXRes: 500,
        focalPlaneYRes: 500,
        focalPlaneUnit: 4,
    };
    const expected = 6 * (Math.hypot(36, 24) / 10); // diagonal crop factor

    it("uses the diagonal crop factor when both axes are present", () => {
        assertClose(getF35mm(both), expected, 1e-9, "both axes");
    });

    it("gives the same result with only the X resolution", () => {
        const { focalPlaneYRes, ...xOnly } = both;
        assertClose(getF35mm(xOnly), expected, 1e-9, "X only");
    });

    it("gives the same result with only the Y resolution", () => {
        const { focalPlaneXRes, ...yOnly } = both;
        assertClose(getF35mm(yOnly), expected, 1e-9, "Y only");
    });
});

describe("computeFov", () => {
    it("matches the 36 × 24 mm full-frame angles for a 3:2 image", () => {
        const fPixel = computeDiagonalPixelFocalLength(50, 6000, 4000);
        const { hfov, vfov, dfov } = computeFov(fPixel, 6000, 4000);
        assertClose(hfov, 39.6, 0.01, "HFOV@50mm");
        assertClose(vfov, 26.99, 0.01, "VFOV@50mm");
        assertClose(dfov, 46.79, 0.01, "DFOV@50mm");
    });

    it("is consistent with the pixel focal length for a 4:3 image", () => {
        const [w, h] = [4000, 3000];
        const fPixel = computeDiagonalPixelFocalLength(30, w, h);
        const { hfov, vfov, dfov } = computeFov(fPixel, w, h);
        const deg2rad = (d) => (d * Math.PI) / 180;

        // Each angle must imply the same focal length in pixels.
        assertClose(w / 2 / Math.tan(deg2rad(hfov) / 2), fPixel, 1e-6, "f from HFOV");
        assertClose(h / 2 / Math.tan(deg2rad(vfov) / 2), fPixel, 1e-6, "f from VFOV");
        assertClose(Math.hypot(w, h) / 2 / Math.tan(deg2rad(dfov) / 2), fPixel, 1e-6, "f from DFOV");

        // …which is not what the 36 × 24 mm model gives for 4:3.
        assertClose(hfov, 59.96, 0.01, "HFOV 4:3 @30mm");
        assertClose(vfov, 46.79, 0.01, "VFOV 4:3 @30mm");
        assertClose(dfov, 71.59, 0.01, "DFOV 4:3 @30mm");
    });
});

describe("computeFov arguments", () => {
    it("rejects the old single-argument call instead of returning NaN", () => {
        assert.throws(() => computeFov(50), /width must be a positive number/);
    });

    it("rejects non-positive or non-finite values", () => {
        assert.throws(() => computeFov(0, 4000, 3000), /fPixel must be a positive number/);
        assert.throws(() => computeFov(3000, 4000, NaN), /height must be a positive number/);
    });
});

describe("computeDiagonalPixelFocalLength", () => {
    it("should be rotation-invariant", () => {
        const f1 = computeDiagonalPixelFocalLength(90, 6000, 4000);
        const f2 = computeDiagonalPixelFocalLength(90, 4000, 6000);
        assert.equal(f1, f2);
    });
});

describe("closeFocusCorrectionFactor", () => {
    it("should return 1 at infinity (null distance)", () => {
        assert.equal(closeFocusCorrectionFactor(100, null), 1);
    });

    it("should return 1 at infinity (0 distance)", () => {
        assert.equal(closeFocusCorrectionFactor(100, 0), 1);
    });

    it("should return 1 when the focal length is unknown", () => {
        assert.equal(closeFocusCorrectionFactor(null, 1.18), 1);
    });

    it("should increase effective focal length for close subjects", () => {
        // 100mm lens focused at ~1.18m → corr ≈ 1.0926 → FOV ≈ 18.7°
        const corr = closeFocusCorrectionFactor(100, 1.18);
        assertClose(corr, 1.0926, 0.001, "correction at 1.18m");
    });

    it("should approach 1 for distant subjects", () => {
        const corr = closeFocusCorrectionFactor(100, 100); // 100m away
        assertClose(corr, 1.001, 0.001, "correction at 100m");
    });
});

describe("computeExifToolFov", () => {
    it("uses the 36 mm side regardless of aspect ratio", () => {
        assertClose(computeExifToolFov(30, 2.69, null), IPHONE_EXIFTOOL_FOV, EXIFTOOL_FOV_TOLERANCE, "30mm");
    });

    it("applies the close-focus correction when a focus distance is given", () => {
        assertClose(
            computeExifToolFov(100, 100, 1.18850222743702),
            NIKON_D750_EXIFTOOL_FOV,
            EXIFTOOL_FOV_TOLERANCE,
            "100mm @ 1.19m"
        );
    });

    it("needs no actual focal length when there is no focus distance", () => {
        assertClose(computeExifToolFov(30, null, null), IPHONE_EXIFTOOL_FOV, EXIFTOOL_FOV_TOLERANCE, "30mm");
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// computeMetrics — the code path analyze() runs after reading the file
// ─────────────────────────────────────────────────────────────────────────────

describe("computeMetrics: ExifTool FOV", () => {
    for (const [name, meta, expected] of [
        ["iPhone 4:3 (HEIC)", IPHONE_HEIC, IPHONE_EXIFTOOL_FOV],
        ["iPhone 4:3 (JPG)", IPHONE_JPG, IPHONE_EXIFTOOL_FOV],
        ["iPhone ultra-wide", IPHONE_ULTRAWIDE, IPHONE_ULTRAWIDE_EXIFTOOL_FOV],
        ["Canon 5DS (scale factor 0.978)", CANON_5DS, CANON_5DS_EXIFTOOL_FOV],
        ["Nikon D750 with focus distance", NIKON_D750, NIKON_D750_EXIFTOOL_FOV],
    ]) {
        it(`matches ExifTool for ${name}`, () => {
            assertClose(computeMetrics(meta).exifToolFov, expected, EXIFTOOL_FOV_TOLERANCE, name);
        });
    }

    it("is unaffected by the applyCloseFocusCorrection option", () => {
        assert.equal(
            computeMetrics(NIKON_D750, { applyCloseFocusCorrection: true }).exifToolFov,
            computeMetrics(NIKON_D750).exifToolFov
        );
    });

    it("ignores SubjectDistance-style fallbacks, as ExifTool does", () => {
        const meta = { ...NIKON_D750, exifToolFocusDistance: null };
        assertClose(computeMetrics(meta).exifToolFov, 20.4079, 1e-3, "no FocusDistance tag");
    });

    it("is available where ExifTool reports none (no FocalLength tag)", () => {
        // ExifTool needs FocalLength and a scale factor; the 35 mm equivalent
        // alone is enough here.
        const meta = { width: 4000, height: 3000, orientation: 1, focalLengthIn35mm: 30 };
        assertClose(computeMetrics(meta).exifToolFov, 61.9275, 1e-3, "35 mm equivalent only");
    });

    it("is available when the focal length comes from focal-plane resolution", () => {
        const { scaleFactor35efl, ...withoutScale } = CANON_5DS;
        const r = computeMetrics(withoutScale);
        assert.equal(r.focalLengthIn35mmSource, "FocalPlaneResolution");
        assertClose(r.exifToolFov, CANON_5DS_EXIFTOOL_FOV, EXIFTOOL_FOV_TOLERANCE, "from focal plane");
    });
});

describe("computeMetrics: orientation", () => {
    it("gives the same result for a rotated HEIC and its upright JPG", () => {
        const heic = computeMetrics(IPHONE_HEIC);
        const jpg = computeMetrics(IPHONE_JPG);

        for (const key of ["visualWidth", "visualHeight", "hfov", "vfov", "dfov", "fPixelDiagonal", "exifToolFov"]) {
            assert.equal(heic[key], jpg[key], key);
        }
        assert.equal(heic.visualWidth, 2316);
        assert.equal(heic.visualHeight, 3088);
    });

    it("reports the narrower angle as HFOV for a portrait image", () => {
        const { hfov, vfov, dfov, fPixelDiagonal } = computeMetrics(IPHONE_HEIC);
        assertClose(hfov, 46.79, 0.01, "portrait HFOV");
        assertClose(vfov, 59.96, 0.01, "portrait VFOV");
        assertClose(dfov, 71.59, 0.01, "portrait DFOV");
        assertClose(fPixelDiagonal, 2676.43, 0.01, "f_pixel");
    });

    it("reports the wider angle as HFOV for a landscape image", () => {
        const { hfov, vfov } = computeMetrics(CANON_5DS);
        assert.ok(hfov > vfov, `expected hfov (${hfov}) > vfov (${vfov})`);
    });

    it("handles a wide 4:3 image", () => {
        const { hfov, vfov, dfov } = computeMetrics(IPHONE_ULTRAWIDE);
        assertClose(hfov, 85.67, 0.01, "ultra-wide HFOV");
        assertClose(vfov, 102.06, 0.01, "ultra-wide VFOV");
        assertClose(dfov, 114.18, 0.01, "ultra-wide DFOV");
    });
});

describe("computeMetrics: close-focus correction", () => {
    const impliedFPixel = (r) =>
        Math.hypot(r.visualWidth, r.visualHeight) / 2 / Math.tan((r.dfov * Math.PI) / 360);

    it("is off by default", () => {
        const r = computeMetrics(NIKON_D750);
        assert.equal(r.closeFocusCorrection, 1);
        assertClose(r.dfov, 24.41, 0.01, "DFOV at infinity");
        assertClose(r.fPixelDiagonal, 16717.95, 0.01, "f_pixel at infinity");
    });

    it("moves the pixel focal length and the angles together", () => {
        const atInfinity = computeMetrics(NIKON_D750);
        const r = computeMetrics(NIKON_D750, { applyCloseFocusCorrection: true });

        // 1 + 100 / (1188.502 − 100)
        assertClose(r.closeFocusCorrection, 1.091869, 1e-6, "correction");
        assertClose(
            r.fPixelDiagonal,
            atInfinity.fPixelDiagonal * r.closeFocusCorrection,
            1e-6,
            "corrected f_pixel"
        );
        assertClose(r.dfov, 22.42, 0.01, "corrected DFOV");
        assertClose(impliedFPixel(r), r.fPixelDiagonal, 1e-6, "f_pixel implied by DFOV");
        assert.ok(r.hfov < atInfinity.hfov && r.vfov < atInfinity.vfov);
    });

    it("leaves the reported 35 mm focal length at its at-infinity value", () => {
        const r = computeMetrics(NIKON_D750, { applyCloseFocusCorrection: true });
        assert.equal(r.focalLengthIn35mm, 100);
        assert.equal(r.focusDistance, NIKON_D750.focusDistance);
    });

    it("does nothing when the image has no focus distance", () => {
        const on = computeMetrics(CANON_5DS, { applyCloseFocusCorrection: true });
        const off = computeMetrics(CANON_5DS);
        assert.equal(on.closeFocusCorrection, 1);
        assert.equal(on.fPixelDiagonal, off.fPixelDiagonal);
    });
});

describe("computeMetrics: pass-through fields", () => {
    it("reports where the 35 mm focal length came from", () => {
        assert.equal(computeMetrics(IPHONE_HEIC).focalLengthIn35mmSource, "FocalLengthIn35mmFormat");
        assert.equal(computeMetrics(CANON_5DS).focalLengthIn35mmSource, "ScaleFactor35efl");
    });

    it("exposes digitalZoomRatio without applying it", () => {
        const { digitalZoomRatio, ...noZoom } = IPHONE_ULTRAWIDE;
        const r = computeMetrics(IPHONE_ULTRAWIDE);
        assert.equal(r.digitalZoomRatio, digitalZoomRatio);
        assert.equal(r.fPixelDiagonal, computeMetrics(noZoom).fPixelDiagonal);
    });
});
