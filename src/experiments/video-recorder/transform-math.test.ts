import { describe, expect, it } from "vitest";
import type { RotationDeg, VideoTransform } from "./camera-types";
import {
  DEFAULT_TRANSFORM,
  buildCssTransform,
  buildFfmpegFilter,
  computeCanvasTransformSpec,
  computePreviewScale,
  computeTransformedDimensions,
  formatTransformSummary,
  isIdentityTransform,
  isQuarterTurn,
  normalizeRotation,
  rotateTransform,
  toggleFlipH,
  toggleFlipV,
} from "./transform-math";

interface Point {
  readonly x: number;
  readonly y: number;
}

function applyCssTransformToPoint(p: Point, transform: VideoTransform): Point {
  // CSS right-to-left: scaleX/scaleY first, then rotate CW in y-down screen coordinates
  let x = transform.flipH ? -p.x : p.x;
  let y = transform.flipV ? -p.y : p.y;
  const rad = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
  };
}

function applyCanvasSpecToPoint(p: Point, srcW: number, srcH: number, transform: VideoTransform): Point {
  const spec = computeCanvasTransformSpec(srcW, srcH, transform);
  // Canvas transforms apply in reverse order: scale -> rotate -> translate
  const sx = p.x * spec.scaleX;
  const sy = p.y * spec.scaleY;
  const cos = Math.round(Math.cos(spec.rotateRad));
  const sin = Math.round(Math.sin(spec.rotateRad));
  const rx = sx * cos - sy * sin;
  const ry = sx * sin + sy * cos;
  return {
    x: rx + spec.translateX - spec.outWidth / 2,
    y: ry + spec.translateY - spec.outHeight / 2,
  };
}

function applyFfmpegFilterToPoint(p: Point, filter: string | null): Point {
  if (!filter) return { ...p };
  let { x, y } = p;
  for (const step of filter.split(",")) {
    if (step === "hflip") {
      x = -x;
    } else if (step === "vflip") {
      y = -y;
    } else if (step === "transpose=1") {
      // 90° clockwise in y-down coordinates: (x, y) -> (-y, x)
      const nextX = -y;
      const nextY = x;
      x = nextX;
      y = nextY;
    } else if (step === "transpose=2") {
      // 90° counter-clockwise in y-down coordinates: (x, y) -> (y, -x)
      const nextX = y;
      const nextY = -x;
      x = nextX;
      y = nextY;
    } else {
      throw new Error(`Unexpected ffmpeg filter step: ${step}`);
    }
  }
  return { x, y };
}

describe("transform-math", () => {
  it("normalizes and rotates transform angles cleanly", () => {
    expect(normalizeRotation(0)).toBe(0);
    expect(normalizeRotation(90)).toBe(90);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(-180)).toBe(180);

    let t = DEFAULT_TRANSFORM;
    expect(isIdentityTransform(t)).toBe(true);

    t = rotateTransform(t, 90);
    expect(t.rotationDeg).toBe(90);
    expect(isQuarterTurn(t.rotationDeg)).toBe(true);

    t = rotateTransform(t, 90);
    expect(t.rotationDeg).toBe(180);
    expect(isQuarterTurn(t.rotationDeg)).toBe(false);

    t = rotateTransform(t, -90);
    expect(t.rotationDeg).toBe(90);

    t = toggleFlipH(toggleFlipV(t));
    expect(t).toEqual({ flipH: true, flipV: true, rotationDeg: 90 });
    expect(formatTransformSummary(t)).toBe("Flip H · Flip V · Rot 90°");
    expect(formatTransformSummary(DEFAULT_TRANSFORM)).toBe("None");
  });

  it("swaps width and height on 90° and 270° rotations", () => {
    expect(computeTransformedDimensions(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(computeTransformedDimensions(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
    expect(computeTransformedDimensions(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
    expect(computeTransformedDimensions(1920, 1080, 270)).toEqual({ width: 1080, height: 1920 });
  });

  it("computes preview fit scale for rotated frames", () => {
    // No scaling needed for 0° and 180°
    expect(computePreviewScale(1920, 1080, 640, 360, 0)).toBe(1);
    expect(computePreviewScale(1920, 1080, 640, 360, 180)).toBe(1);

    // 16:9 landscape video in 16:9 container rotated 90° must scale by 9/16 = 0.5625
    expect(computePreviewScale(1920, 1080, 640, 360, 90)).toBeCloseTo(9 / 16, 4);
    expect(computePreviewScale(1920, 1080, 640, 360, 270)).toBeCloseTo(9 / 16, 4);

    // 4:3 container with 16:9 video rotated 90°: displayed is 400x225 -> rotated 225x400 inside 400x300 -> scale 300/400 = 0.75
    expect(computePreviewScale(1920, 1080, 400, 300, 90)).toBeCloseTo(0.75, 4);

    // Portrait video in 16:9 container rotated 90° scales up to fill container
    expect(computePreviewScale(1080, 1920, 640, 360, 90)).toBeCloseTo(16 / 9, 4);

    // Unmeasured container fallback
    expect(computePreviewScale(1920, 1080, 0, 0, 90)).toBeCloseTo(9 / 16, 4);
  });

  it("generates CSS transform strings in canonical flip-then-rotate order", () => {
    expect(buildCssTransform(DEFAULT_TRANSFORM)).toBe("none");
    expect(buildCssTransform({ flipH: true, flipV: false, rotationDeg: 0 })).toBe("scaleX(-1)");
    expect(buildCssTransform({ flipH: false, flipV: true, rotationDeg: 0 })).toBe("scaleY(-1)");
    expect(buildCssTransform({ flipH: true, flipV: false, rotationDeg: 90 })).toBe("rotate(90deg) scaleX(-1)");
    expect(buildCssTransform({ flipH: true, flipV: true, rotationDeg: 270 }, 0.5625)).toBe("scale(0.5625) rotate(270deg) scaleX(-1) scaleY(-1)");
  });

  it("produces exact Canvas 2D transform specs with centered draw coordinates", () => {
    const spec90 = computeCanvasTransformSpec(1920, 1080, { flipH: true, flipV: false, rotationDeg: 90 });
    expect(spec90).toEqual({
      outWidth: 1080,
      outHeight: 1920,
      translateX: 540,
      translateY: 960,
      rotateRad: Math.PI / 2,
      scaleX: -1,
      scaleY: 1,
      drawX: -960,
      drawY: -540,
    });
  });

  it("builds exact ffmpeg -vf filter hints for key transform combinations", () => {
    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotationDeg: 0 })).toBeNull();
    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotationDeg: 0 })).toBe("hflip");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotationDeg: 0 })).toBe("vflip");
    expect(buildFfmpegFilter({ flipH: true, flipV: true, rotationDeg: 0 })).toBe("hflip,vflip");

    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotationDeg: 90 })).toBe("transpose=1");
    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotationDeg: 90 })).toBe("hflip,transpose=1");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotationDeg: 90 })).toBe("vflip,transpose=1");
    expect(buildFfmpegFilter({ flipH: true, flipV: true, rotationDeg: 90 })).toBe("transpose=2");

    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotationDeg: 180 })).toBe("hflip,vflip");
    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotationDeg: 180 })).toBe("vflip");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotationDeg: 180 })).toBe("hflip");
    expect(buildFfmpegFilter({ flipH: true, flipV: true, rotationDeg: 180 })).toBeNull();

    expect(buildFfmpegFilter({ flipH: false, flipV: false, rotationDeg: 270 })).toBe("transpose=2");
    expect(buildFfmpegFilter({ flipH: true, flipV: false, rotationDeg: 270 })).toBe("hflip,transpose=2");
    expect(buildFfmpegFilter({ flipH: false, flipV: true, rotationDeg: 270 })).toBe("vflip,transpose=2");
    expect(buildFfmpegFilter({ flipH: true, flipV: true, rotationDeg: 270 })).toBe("transpose=1");
  });

  it("keeps CSS preview, Canvas 2D baked pipeline, and FFmpeg filter pixel-identical across all 16 combinations", () => {
    const testPoint: Point = { x: 3, y: -1 };
    const rotations: readonly RotationDeg[] = [0, 90, 180, 270];

    for (const flipH of [false, true]) {
      for (const flipV of [false, true]) {
        for (const rotationDeg of rotations) {
          const transform: VideoTransform = { flipH, flipV, rotationDeg };
          const cssPoint = applyCssTransformToPoint(testPoint, transform);
          const canvasPoint = applyCanvasSpecToPoint(testPoint, 1280, 720, transform);
          const ffmpegPoint = applyFfmpegFilterToPoint(testPoint, buildFfmpegFilter(transform));

          expect(canvasPoint.x).toBeCloseTo(cssPoint.x, 5);
          expect(canvasPoint.y).toBeCloseTo(cssPoint.y, 5);
          expect(ffmpegPoint.x).toBeCloseTo(cssPoint.x, 5);
          expect(ffmpegPoint.y).toBeCloseTo(cssPoint.y, 5);
        }
      }
    }
  });
});
