import { describe, expect, it } from "vitest";
import {
  IDENTITY_TRANSFORM,
  buildFfmpegCommandHint,
  buildFfmpegFilter,
  buildPreviewTransformCss,
  computeQuarterTurnFitScale,
  computeTransformedDimensions,
  isIdentityTransform,
  rotateClockwise,
} from "./transform";

describe("transform helpers", () => {
  it("detects identity transform and cycles clockwise rotations", () => {
    expect(isIdentityTransform(IDENTITY_TRANSFORM)).toBe(true);
    expect(isIdentityTransform({ flipH: true, flipV: false, rotate: 0 })).toBe(false);
    expect(isIdentityTransform({ flipH: false, flipV: false, rotate: 90 })).toBe(false);

    expect(rotateClockwise(0)).toBe(90);
    expect(rotateClockwise(90)).toBe(180);
    expect(rotateClockwise(180)).toBe(270);
    expect(rotateClockwise(270)).toBe(0);
  });

  it("swaps canvas dimensions on 90° and 270° rotations only", () => {
    expect(computeTransformedDimensions(1920, 1080, { flipH: false, flipV: false, rotate: 0 })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(computeTransformedDimensions(1920, 1080, { flipH: true, flipV: false, rotate: 90 })).toEqual({
      width: 1080,
      height: 1920,
    });
    expect(computeTransformedDimensions(1920, 1080, { flipH: false, flipV: true, rotate: 180 })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(computeTransformedDimensions(1920, 1080, { flipH: false, flipV: false, rotate: 270 })).toEqual({
      width: 1080,
      height: 1920,
    });
  });

  it("computes exact fit scale for quarter-turn rotations inside a 16:9 viewport", () => {
    // 16:9 landscape rotated 90° inside 16:9 box scales down by 9/16 = 0.5625
    expect(computeQuarterTurnFitScale(1920, 1080, 16 / 9)).toBeCloseTo(9 / 16, 4);
    // 9:16 portrait rotated 90° inside 16:9 box fills container with scale 16/9
    expect(computeQuarterTurnFitScale(1080, 1920, 16 / 9)).toBeCloseTo(16 / 9, 4);
    // 1:1 square rotated 90° stays 1:1
    expect(computeQuarterTurnFitScale(1000, 1000, 16 / 9)).toBeCloseTo(1, 4);
    // Invalid dimensions fallback safely to 1
    expect(computeQuarterTurnFitScale(0, 1080)).toBe(1);
  });

  it("builds preview CSS transforms in canonical scale -> rotate -> flip order", () => {
    expect(buildPreviewTransformCss(IDENTITY_TRANSFORM, 1920, 1080)).toEqual({
      transform: "none",
      scaleToFit: 1,
      isQuarterTurn: false,
    });

    const flippedAndRotated = buildPreviewTransformCss({ flipH: true, flipV: false, rotate: 90 }, 1920, 1080, 16 / 9);
    expect(flippedAndRotated.isQuarterTurn).toBe(true);
    expect(flippedAndRotated.scaleToFit).toBeCloseTo(0.5625, 4);
    expect(flippedAndRotated.transform).toBe("scale(0.5625) rotate(90deg) scaleX(-1)");

    const flippedBoth180 = buildPreviewTransformCss({ flipH: true, flipV: true, rotate: 180 }, 1920, 1080);
    expect(flippedBoth180.transform).toBe("rotate(180deg) scaleX(-1) scaleY(-1)");
    expect(flippedBoth180.scaleToFit).toBe(1);

    const square270 = buildPreviewTransformCss({ flipH: false, flipV: false, rotate: 270 }, 1000, 1000, 16 / 9);
    expect(square270.transform).toBe("rotate(270deg)");
  });

  it("generates matching ffmpeg -vf filter graphs and CLI hints", () => {
    expect(buildFfmpegFilter(IDENTITY_TRANSFORM)).toBeNull();
    expect(buildFfmpegCommandHint("clip.webm", IDENTITY_TRANSFORM)).toBeNull();

    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotate: 0 })).toBe("hflip");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotate: 0 })).toBe("vflip");
    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotate: 90 })).toBe("transpose=1");
    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotate: 180 })).toBe("transpose=1,transpose=1");
    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotate: 270 })).toBe("transpose=2");
    expect(buildFfmpegFilter({ flipH: true, flipV: true, rotate: 270 })).toBe("hflip,vflip,transpose=2");

    expect(buildFfmpegCommandHint("monitor-1.webm", { flipH: true, flipV: false, rotate: 90 })).toBe(
      'ffmpeg -i "monitor-1.webm" -vf "hflip,transpose=1" -c:a copy "monitor-1_transformed.webm"',
    );
  });
});
