import { describe, expect, it } from "vitest";
import {
  analyzeFrameRegion,
  computeSampleDimensions,
  computeSliderTicks,
  computeVisibleVideoRect,
  createFocusMarkerTracker,
  createReticleFromDrag,
  mapStageRectToVideoRect,
  moveReticle,
  normalizedRectToPixelRect,
  pickAutoModeOption,
  pushSharpnessSample,
  rangeValueToVerticalRatio,
  recordFocusSliderAdjustment,
  resizeReticle,
  verticalPositionToRangeValue,
} from "./camera-metering";

function makeSolidRgbFrame(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

function makeCheckerFrame(width: number, height: number, dark: number, light: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = (x + y) % 2 === 0 ? dark : light;
      const idx = (y * width + x) * 4;
      buf[idx] = v;
      buf[idx + 1] = v;
      buf[idx + 2] = v;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

describe("camera-metering", () => {
  it("handles reticle drag creation, clamping, moving, resizing, and pillarbox coordinate mapping", () => {
    expect(createReticleFromDrag(0.5, 0.5, 0.51, 0.51)).toBeNull();

    const rect = createReticleFromDrag(0.7, 0.6, 0.3, 0.2)!;
    expect(rect.x).toBeCloseTo(0.3, 5);
    expect(rect.y).toBeCloseTo(0.2, 5);
    expect(rect.width).toBeCloseTo(0.4, 5);

    const moved = moveReticle(rect, 0.9, -0.5);
    expect(moved.x + moved.width).toBeLessThanOrEqual(1.0001);
    expect(moved.y).toBeGreaterThanOrEqual(0);

    const resized = resizeReticle(rect, 1.5, 0.21);
    expect(resized.x + resized.width).toBeCloseTo(1, 5);
    expect(resized.height).toBeGreaterThanOrEqual(0.06);

    const vis = computeVisibleVideoRect(980, 440, 1920, 1080, 0);
    expect(vis.width).toBeLessThan(1);
    expect(mapStageRectToVideoRect({ x: 0, y: 0.1, width: 0.05, height: 0.3 }, vis)).toBeNull();

    const mapped = mapStageRectToVideoRect({ x: 0.05, y: 0.1, width: 0.25, height: 0.3 }, vis)!;
    expect(mapped.x).toBeCloseTo(0, 5);

    // Quarter-turn swaps sample aspect ratio
    expect(computeSampleDimensions(1920, 1080, 0, 160)).toEqual({ width: 160, height: 90 });
    expect(computeSampleDimensions(1920, 1080, 90, 160)).toEqual({ width: 90, height: 160 });
    expect(normalizedRectToPixelRect({ x: 0.25, y: 0.5, width: 0.5, height: 0.5 }, 160, 90)).toEqual({ x: 40, y: 45, width: 80, height: 45 });
  });

  it("ranks sharpness monotonically with edge contrast and classifies under, ok, over, and high-contrast scenes", () => {
    const flat = analyzeFrameRegion(makeSolidRgbFrame(40, 40, 128, 128, 128), 40, 40, null);
    const lowContrast = analyzeFrameRegion(makeCheckerFrame(40, 40, 110, 145), 40, 40, null);
    const highContrast = analyzeFrameRegion(makeCheckerFrame(40, 40, 20, 235), 40, 40, null);

    expect(flat.sharpness).toBe(0);
    expect(lowContrast.sharpness).toBeGreaterThan(0);
    expect(highContrast.sharpness).toBeGreaterThan(lowContrast.sharpness * 10);

    // Split black/white frame: left ROI is under, right ROI is over, full frame is both
    const split = new Uint8ClampedArray(40 * 20 * 4);
    for (let y = 0; y < 20; y += 1) {
      for (let x = 0; x < 40; x += 1) {
        const v = x < 20 ? 0 : 255;
        const idx = (y * 40 + x) * 4;
        split[idx] = v;
        split[idx + 1] = v;
        split[idx + 2] = v;
        split[idx + 3] = 255;
      }
    }
    expect(analyzeFrameRegion(split, 40, 20, { x: 0, y: 0, width: 0.4, height: 1 }).histogram.exposureStatus).toBe("under");
    expect(analyzeFrameRegion(split, 40, 20, { x: 0.6, y: 0, width: 0.4, height: 1 }).histogram.exposureStatus).toBe("over");
    expect(analyzeFrameRegion(split, 40, 20, null).histogram.exposureStatus).toBe("both");

    // Warm single-channel highlight blowout is caught even when weighted luma is moderate
    expect(analyzeFrameRegion(makeSolidRgbFrame(40, 20, 244, 212, 160), 40, 20, null).histogram.exposureStatus).toBe("over");

    // Well-exposed midtone frame with small dark background stays balanced ("ok")
    const portrait = new Uint8ClampedArray(100 * 10 * 4);
    for (let i = 0; i < 1000; i += 1) {
      const v = i < 150 ? 4 : i < 970 ? 95 + (i % 60) : 233;
      portrait[i * 4] = v;
      portrait[i * 4 + 1] = v;
      portrait[i * 4 + 2] = v;
      portrait[i * 4 + 3] = 255;
    }
    expect(analyzeFrameRegion(portrait, 100, 10, null).histogram.exposureStatus).toBe("ok");
  });

  it("maps vertical slider positions and focus adjustment gesture markers accurately", () => {
    const range = { min: 0, max: 50, step: 5 };
    const ticks = computeSliderTicks(range, 48);
    expect(ticks[0].value).toBe(0);
    expect(ticks[ticks.length - 1].value).toBe(50);
    expect(verticalPositionToRangeValue(0, range)).toBe(50);
    expect(verticalPositionToRangeValue(1, range)).toBe(0);
    expect(rangeValueToVerticalRatio(verticalPositionToRangeValue(0.3, range), range)).toBeCloseTo(0.7, 1);
    expect(pickAutoModeOption(["manual", "continuous"])).toBe("continuous");

    let tracker = createFocusMarkerTracker();
    let history = [] as ReturnType<typeof pushSharpnessSample>["history"];

    // No-op move does not create marker
    expect(recordFocusSliderAdjustment(tracker, 25, 25, 100, { isNewGesture: true }).marked).toBe(false);

    // Distinct gesture marks next sample, rapid follow-up coalesces, pause triggers new marker
    const g1 = recordFocusSliderAdjustment(tracker, 25, 30, 120, { isNewGesture: true });
    expect(g1.marked).toBe(true);
    ({ history, tracker } = pushSharpnessSample(history, 1200, g1.tracker, 3));
    expect(history[0].focusMarker).toBe(true);

    const g2 = recordFocusSliderAdjustment(tracker, 30, 35, 200, { isNewGesture: false });
    expect(g2.marked).toBe(false);
    ({ history, tracker } = pushSharpnessSample(history, 1800, g2.tracker, 3));
    expect(history[1].focusMarker).toBe(false);

    const g3 = recordFocusSliderAdjustment(tracker, 35, 40, 600, { isNewGesture: false });
    expect(g3.marked).toBe(true);
    ({ history, tracker } = pushSharpnessSample(history, 2400, g3.tracker, 3));
    expect(history[2].focusMarker).toBe(true);
  });
});
