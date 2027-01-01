import { describe, expect, it } from "vitest";
import {
  IDENTITY_TRANSFORM,
  buildCssTransform,
  buildFfmpegFilter,
  computePreviewFitScale,
  formatTransformSummary,
  getTransformedDimensions,
  isIdentityTransform,
  rotateTransform,
  toggleFlipH,
  toggleFlipV,
} from "./transform";
import type { RotationDegrees } from "./types";

describe("transform math", () => {
  it("toggles flips and wraps rotations cleanly across 0/90/180/270", () => {
    let t = IDENTITY_TRANSFORM;
    expect(isIdentityTransform(t)).toBe(true);

    t = toggleFlipH(t);
    expect(t.flipH).toBe(true);
    t = toggleFlipV(t);
    expect(t.flipV).toBe(true);
    t = rotateTransform(t, -90);
    expect(t.rotation).toBe(270);
    t = rotateTransform(t, 90);
    expect(t.rotation).toBe(0);
    expect(formatTransformSummary(t)).toBe("H V");
  });

  it("swaps output dimensions on 90° and 270° rotations", () => {
    expect(getTransformedDimensions(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(getTransformedDimensions(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
    expect(getTransformedDimensions(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
    expect(getTransformedDimensions(1920, 1080, 270)).toEqual({ width: 1080, height: 1920 });
  });

  it("computes preview fit scale <= 1 for 90°/270° rotations", () => {
    expect(computePreviewFitScale(640, 360, 1920, 1080, 0)).toBe(1);
    const scale90 = computePreviewFitScale(640, 360, 1920, 1080, 90);
    expect(scale90).toBeCloseTo(360 / 640, 4);
  });

  it("generates matching CSS and simplified ffmpeg filters for all 16 combinations", () => {
    const rotations: RotationDegrees[] = [0, 90, 180, 270];
    for (const flipH of [false, true]) {
      for (const flipV of [false, true]) {
        for (const rotation of rotations) {
          const t = { flipH, flipV, rotation };
          const css = buildCssTransform(t);
          const ff = buildFfmpegFilter(t);
          if (!flipH && !flipV && rotation === 0) {
            expect(css).toBe("none");
            expect(ff).toBeNull();
          } else {
            expect(css).not.toBe("none");
            // flipH + flipV + 180° cancels out to identity!
            if (flipH && flipV && rotation === 180) {
              expect(ff).toBeNull();
            } else {
              expect(ff).not.toBeNull();
            }
          }
        }
      }
    }

    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotation: 90 })).toBe("hflip,transpose=1");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotation: 180 })).toBe("hflip");
    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotation: 180 })).toBe("vflip");
    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotation: 270 })).toBe("transpose=2");
  });
});
