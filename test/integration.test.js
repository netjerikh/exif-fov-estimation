import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exiftool } from "exiftool-vendored";

import { analyze } from "../src/index.js";
import { extractExif, shutdown } from "../src/exif.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const INDEX_JS = join(ROOT, "src", "index.js");
const BATCH_JS = join(ROOT, "src", "batch.js");
const ASSETS_DIR = join(ROOT, "assets");

/**
 * Fixtures: tiny solid-grey JPEGs whose only metadata is the tags below.
 *
 * phone-portrait.jpg       40 × 30 px, Orientation 6 (Rotate 90 CW),
 *                          FocalLength 2.69, FocalLengthIn35mmFormat 30
 * apsc-focalplane-cm.jpg   60 × 40 px, FocalLength 100, SubjectDistance 1.1885,
 *                          FocalPlaneX/YResolution 25.531915 / 25.641026 px/cm
 *                          (a 23.5 × 15.6 mm sensor), FocalPlaneResolutionUnit 3
 * equivalent-only.jpg      40 × 30 px, FocalLengthIn35mmFormat 30 and nothing else
 */
const PHONE = join(__dirname, "fixtures", "phone-portrait.jpg");
const APSC = join(__dirname, "fixtures", "apsc-focalplane-cm.jpg");
const EQUIV_ONLY = join(__dirname, "fixtures", "equivalent-only.jpg");

// ExifTool converts to degrees with 3.14159 rather than π.
const EXIFTOOL_FOV_TOLERANCE = 1e-3;

function assertClose(actual, expected, tolerance, label) {
    assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${label}: expected ~${expected} ±${tolerance}, got ${actual}`
    );
}

/**
 * The FOV ExifTool reports for a file, read independently of extractExif().
 * The numeric tag is "<degrees> <field width in metres>" when a focus distance
 * is present, and a plain number otherwise.
 */
async function exifToolOwnFov(filePath) {
    const raw = await exiftool.read(filePath, { numericTags: ["FOV"] });
    if (raw.FOV == null) return null;
    return Number(String(raw.FOV).split(" ")[0]);
}

function runNode(args, options = {}) {
    return spawnSync(process.execPath, args, { encoding: "utf8", ...options });
}

after(async () => {
    await shutdown();
});

describe("extractExif", () => {
    it("returns unrounded numeric values", async () => {
        const meta = await extractExif(PHONE);
        assert.equal(meta.focalLength, 2.69); // ExifTool prints "2.7 mm"
        assert.equal(meta.focalLengthIn35mm, 30);
        assert.equal(meta.orientation, 6);
        assert.equal(meta.width, 40);
        assert.equal(meta.height, 30);
        assertClose(meta.scaleFactor35efl, 11.1524163568773, 1e-9, "scale factor"); // prints "11.2"
    });

    it("returns the focal-plane unit as its numeric code", async () => {
        const meta = await extractExif(APSC);
        assert.equal(meta.focalPlaneUnit, 3); // ExifTool prints "cm"
        assertClose(meta.focalPlaneXRes, 25.531915, 1e-5, "X resolution");
        assertClose(meta.focalPlaneYRes, 25.641026, 1e-5, "Y resolution");
        assertClose(meta.scaleFactor35efl, 1.53392, 1e-5, "scale factor"); // prints "1.5"
    });

    it("keeps ExifTool's FocusDistance separate from the SubjectDistance fallback", async () => {
        const meta = await extractExif(APSC);
        assert.equal(meta.focusDistance, 1.1885);
        assert.equal(meta.exifToolFocusDistance, null);
    });
});

describe("analyze", () => {
    it("handles a rotated 4:3 image", async () => {
        const r = await analyze(PHONE);
        assert.equal(r.file, PHONE);
        assert.equal(r.visualWidth, 30);
        assert.equal(r.visualHeight, 40);
        assert.equal(r.focalLengthIn35mmSource, "FocalLengthIn35mmFormat");
        assertClose(r.hfov, 46.79, 0.01, "HFOV");
        assertClose(r.vfov, 59.96, 0.01, "VFOV");
        assertClose(r.dfov, 71.59, 0.01, "DFOV");
    });

    it("uses the unrounded scale factor for a crop sensor", async () => {
        const r = await analyze(APSC);
        assert.equal(r.focalLengthIn35mmSource, "ScaleFactor35efl");
        assertClose(r.focalLengthIn35mm, 153.392, 1e-3, "f35"); // 150 if rounded to 1.5
    });

    it("keeps the pixel focal length consistent under close-focus correction", async () => {
        const r = await analyze(APSC, { applyCloseFocusCorrection: true });
        const implied =
            Math.hypot(r.visualWidth, r.visualHeight) / 2 / Math.tan((r.dfov * Math.PI) / 360);
        assert.ok(r.closeFocusCorrection > 1);
        assertClose(implied, r.fPixelDiagonal, 1e-6, "f_pixel implied by DFOV");
    });

    for (const [name, file] of [["phone-portrait.jpg", PHONE], ["apsc-focalplane-cm.jpg", APSC]]) {
        it(`exifToolFov matches ExifTool's own FOV tag for ${name}`, async () => {
            const expected = await exifToolOwnFov(file);
            assert.notEqual(expected, null);
            const { exifToolFov } = await analyze(file);
            assertClose(exifToolFov, expected, EXIFTOOL_FOV_TOLERANCE, name);
        });
    }

    it("reports exifToolFov even when ExifTool itself reports none", async () => {
        // No FocalLength tag: ExifTool computes no FOV, but the 35 mm
        // equivalent alone is enough to compute it here.
        assert.equal(await exifToolOwnFov(EQUIV_ONLY), null);
        const r = await analyze(EQUIV_ONLY);
        assert.equal(r.focalLength, null);
        assertClose(r.exifToolFov, 61.9275, 1e-3, "ExifTool FOV");
        assertClose(r.hfov, 59.96, 0.01, "HFOV");
        assertClose(r.vfov, 46.79, 0.01, "VFOV");
    });

    it("rejects an image with no focal-length metadata", async () => {
        await assert.rejects(() => analyze(join(__dirname, "fov.test.js")), /Cannot determine|dimensions/);
    });
});

describe("local photographs in assets/ (skipped when absent)", () => {
    const IMAGE_EXTENSIONS = new Set([
        ".jpg", ".jpeg", ".png", ".tiff", ".tif", ".heic", ".heif",
        ".avif", ".webp", ".dng", ".cr2", ".nef", ".arw",
    ]);
    const files = existsSync(ASSETS_DIR)
        ? readdirSync(ASSETS_DIR, { recursive: true })
            .filter((f) => IMAGE_EXTENSIONS.has(extname(f).toLowerCase()))
            .map((f) => join(ASSETS_DIR, f))
        : [];

    it("exifToolFov matches ExifTool's own FOV tag", { skip: files.length === 0 }, async (t) => {
        let compared = 0;
        for (const file of files) {
            const expected = await exifToolOwnFov(file);
            if (expected === null) continue; // ExifTool has no FOV for this file
            const { exifToolFov } = await analyze(file);
            assertClose(exifToolFov, expected, EXIFTOOL_FOV_TOLERANCE, file);
            compared++;
        }
        if (compared === 0) t.skip("no local photograph has an ExifTool FOV");
    });
});

describe("importing the library", () => {
    // A script that imports the library must not trigger the CLI, whatever it
    // is called.  "index.js" and "x.js" used to: the old check compared only
    // the end of the filename.
    for (const name of ["index.js", "x.js", "main.mjs"]) {
        it(`does not run the CLI when imported from ${name}`, () => {
            const dir = mkdtempSync(join(tmpdir(), "fov-import-"));
            try {
                writeFileSync(join(dir, "package.json"), '{"type":"module"}');
                writeFileSync(
                    join(dir, name),
                    `import { analyze } from ${JSON.stringify(pathToFileURL(INDEX_JS).href)};\n` +
                    `console.log("imported:" + typeof analyze);\n`
                );
                const res = runNode([join(dir, name)]);
                assert.equal(res.status, 0, res.stderr);
                assert.equal(res.stdout.trim(), "imported:function");
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }
});

describe("CLI", () => {
    it("prints results when run directly", () => {
        const res = runNode([INDEX_JS, PHONE]);
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout, /HFOV:\s+46\.79°/);
        assert.match(res.stdout, /ExifTool FOV:\s+61\.93°/);
    });

    it("prints an ExifTool FOV even when ExifTool reports none", () => {
        const res = runNode([INDEX_JS, EQUIV_ONLY]);
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout, /ExifTool FOV:\s+61\.93°/);
    });

    it("works when given a relative path", () => {
        const res = runNode(["src/index.js", PHONE], { cwd: ROOT });
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout, /FOV Estimation Results/);
    });

    it("exits 1 with a usage message when no image is given", () => {
        const res = runNode([INDEX_JS]);
        assert.equal(res.status, 1);
        assert.match(res.stderr, /Usage:/);
    });

    it("exits 1 when the image cannot be analysed", () => {
        const res = runNode([INDEX_JS, join(__dirname, "does-not-exist.jpg")]);
        assert.equal(res.status, 1);
        assert.match(res.stderr, /Error:/);
    });
});

describe("batch", () => {
    it("exits non-zero exactly when a file failed", { skip: !existsSync(ASSETS_DIR) }, () => {
        const res = runNode([BATCH_JS]);
        const summary = res.stdout.match(/(\d+) succeeded, (\d+) failed/);
        assert.ok(summary, "batch summary line not found");
        assert.equal(res.status, Number(summary[2]) > 0 ? 1 : 0);
    });
});
