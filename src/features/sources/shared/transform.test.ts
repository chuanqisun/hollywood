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

describe("video transform math", () => {
  it("rotates, flips, computes dimensions, CSS transforms, and ffmpeg filters consistently", () => {
    expect(isIdentityTransform(IDENTITY_TRANSFORM)).toBe(true);
    const rotated = rotateTransform(toggleFlipH(IDENTITY_TRANSFORM), 90);
    expect(isIdentityTransform(rotated)).toBe(false);
    expect(getTransformedDimensions(1920, 1080, rotated.rotation)).toEqual({ width: 1080, height: 1920 });
    expect(buildCssTransform(rotated)).toBe("rotate(90deg) scale(-1, 1)");
    expect(buildFfmpegFilter(rotated)).toBe("hflip,transpose=1");
    expect(formatTransformSummary(rotated)).toBe("H 90°");

    // FlipH + FlipV + 180° cancels out to identity in ffmpeg
    const canceled = rotateTransform(toggleFlipV(toggleFlipH(IDENTITY_TRANSFORM)), 90);
    const canceled180 = rotateTransform(canceled, 90);
    expect(buildFfmpegFilter(canceled180)).toBeNull();
  });

  it("scales 90°/270° rotated videos to fit inside landscape containers", () => {
    expect(computePreviewFitScale(640, 360, 1920, 1080, 0)).toBe(1);
    const fit90 = computePreviewFitScale(640, 360, 1920, 1080, 90);
    expect(fit90).toBeCloseTo(360 / 640, 4);
  });
});
