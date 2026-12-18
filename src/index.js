#!/usr/bin/env node

/**
 * FOV Estimation CLI
 *
 * Usage:   node src/index.js <image-path>
 *
 * Extracts EXIF metadata from the supplied image and prints:
 *   • Diagonal pixel focal length (f_pixel)
 *   • Horizontal, Vertical, and Diagonal FOV in degrees
 *   • The FOV as ExifTool computes it
 */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractExif, shutdown } from "./exif.js";
import { computeMetrics } from "./compute.js";

/**
 * Analyse an image and return all FOV / focal-length metrics.
 *
 * The pixel focal length and HFOV / VFOV / DFOV describe one pinhole camera:
 * they are all derived from the same 35 mm-equivalent focal length (treated
 * as a diagonal equivalence) and the image's pixel dimensions.  An optional
 * close-focus correction can be applied to account for the effective focal
 * length increase when the subject is at a finite distance (thin-lens
 * equation); it moves the pixel focal length and the angles together.
 *
 * `exifToolFov` is separate: it is the FOV as ExifTool computes it, and is
 * available even for images where ExifTool itself reports none.
 *
 * @param {string}  filePath – path to an image file
 * @param {{ applyCloseFocusCorrection?: boolean }} [options]
 * @returns {Promise<object>} – result object with all computed values
 */
export async function analyze(filePath, options = {}) {
    const meta = await extractExif(filePath);
    return { file: filePath, ...computeMetrics(meta, options) };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

async function main() {
    const filePath = process.argv[2];

    if (!filePath) {
        console.error("Usage: node src/index.js <image-path>");
        process.exitCode = 1;
        return;
    }

    try {
        const result = await analyze(filePath);

        console.log();
        console.log("┌─────────────────────────────────────────────────┐");
        console.log("│           FOV Estimation Results                │");
        console.log("├─────────────────────────────────────────────────┤");
        console.log(`│  File:               ${result.file}`);
        console.log(
            `│  Raw dimensions:     ${result.rawWidth} × ${result.rawHeight} px`
        );
        console.log(`│  Orientation:        ${result.orientation}`);
        console.log(
            `│  Visual dimensions:  ${result.visualWidth} × ${result.visualHeight} px`
        );
        console.log(
            `│  Focal length:       ${result.focalLength?.toFixed(2) ?? "N/A"} mm`
        );
        console.log(
            `│  Focal length (35mm):${result.focalLengthIn35mm.toFixed(2)} mm`
        );
        console.log(`│  35mm source:        ${result.focalLengthIn35mmSource}`);
        console.log(
            `│  Scale Factor:       ${result.scaleFactor35efl?.toFixed(2) ?? "N/A"}`
        );
        console.log("├─────────────────────────────────────────────────┤");
        console.log(
            `│  f_pixel (diagonal): ${result.fPixelDiagonal.toFixed(2)} px`
        );
        console.log("├─────────────────────────────────────────────────┤");
        console.log(`│  HFOV:               ${result.hfov.toFixed(2)}°`);
        console.log(`│  VFOV:               ${result.vfov.toFixed(2)}°`);
        console.log(`│  DFOV:               ${result.dfov.toFixed(2)}°`);
        console.log(`│  ExifTool FOV:       ${result.exifToolFov.toFixed(2)}°`);
        console.log("└─────────────────────────────────────────────────┘");
        console.log();
    } catch (err) {
        console.error(`Error: ${err.message}`);
        process.exitCode = 1;
    } finally {
        await shutdown();
    }
}

// Only run CLI when this file is the script Node was started with, not when
// it is imported.  Compare full resolved paths: a filename comparison would
// also match any importing script that happens to be called index.js.
function isDirectRun() {
    if (!process.argv[1]) return false;
    try {
        return (
            realpathSync(process.argv[1]) ===
            realpathSync(fileURLToPath(import.meta.url))
        );
    } catch {
        return false;
    }
}

if (isDirectRun()) {
    main();
}
