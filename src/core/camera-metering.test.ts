import { describe, expect, it } from "vitest";
import {
  analyzeFrameRegion,
  classifyExposureStatus,
  computeSampleDimensions,
  computeSliderTicks,
  computeVisibleVideoRect,
  createFocusMarkerTracker,
  createReticleFromDrag,
  formatExposureValue,
  formatFocusValue,
  isManualAssistMode,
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

function makeSolidFrame(width: number, height: number, luma: number): Uint8ClampedArray {
  return makeSolidRgbFrame(width, height, luma, luma, luma);
}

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
  it("detects manual focus or manual exposure mode independently", () => {
    expect(isManualAssistMode("continuous", "continuous")).toBe(false);
    expect(isManualAssistMode("manual", "continuous")).toBe(true);
    expect(isManualAssistMode("continuous", "manual")).toBe(true);
    expect(isManualAssistMode("manual", "manual")).toBe(true);
    expect(pickAutoModeOption(["manual", "continuous"])).toBe("continuous");
    expect(pickAutoModeOption(["manual", "auto"])).toBe("auto");
  });

  it("handles reticle creation, dragging, resizing, clamping, and pixel rect mapping", () => {
    // Tiny accidental click does not create a reticle
    expect(createReticleFromDrag(0.5, 0.5, 0.51, 0.51)).toBeNull();

    // Reverse drag normalizes coordinates
    const rect = createReticleFromDrag(0.7, 0.6, 0.3, 0.2)!;
    expect(rect.x).toBeCloseTo(0.3, 5);
    expect(rect.y).toBeCloseTo(0.2, 5);
    expect(rect.width).toBeCloseTo(0.4, 5);
    expect(rect.height).toBeCloseTo(0.4, 5);

    // Move clamps cleanly inside [0..1]
    const moved = moveReticle(rect, 0.9, -0.5);
    expect(moved.x).toBeCloseTo(0.6, 5);
    expect(moved.y).toBeCloseTo(0, 5);
    expect(moved.width).toBeCloseTo(0.4, 5);

    // Resize respects minimum size and 1.0 boundary
    const resized = resizeReticle(rect, 1.5, 0.21);
    expect(resized.width).toBeCloseTo(0.7, 5);
    expect(resized.height).toBeCloseTo(0.06, 5);

    expect(normalizedRectToPixelRect(null, 160, 90)).toEqual({ x: 0, y: 0, width: 160, height: 90 });
    expect(normalizedRectToPixelRect({ x: 0.25, y: 0.5, width: 0.5, height: 0.5 }, 160, 90)).toEqual({
      x: 40,
      y: 45,
      width: 80,
      height: 45,
    });
  });

  it("maps stage reticle coordinates accurately onto pillarboxed, letterboxed, and rotated video content", () => {
    // Wide stage (980x440) containing a 16:9 video -> ~10.1% black pillarbox on left and right
    const vis = computeVisibleVideoRect(980, 440, 1920, 1080, 0);
    expect(vis.y).toBeCloseTo(0, 5);
    expect(vis.height).toBeCloseTo(1, 5);
    expect(vis.width).toBeCloseTo((440 * (16 / 9)) / 980, 4);
    expect(vis.x).toBeCloseTo((1 - vis.width) / 2, 4);

    // Reticle drawn starting slightly in the left pillarbox over the video's left edge maps strictly to video x=0
    const mappedEdge = mapStageRectToVideoRect({ x: 0.05, y: 0.1, width: 0.25, height: 0.3 }, vis)!;
    expect(mappedEdge.x).toBeCloseTo(0, 5);
    expect(mappedEdge.y).toBeCloseTo(0.1, 5);
    expect(mappedEdge.width).toBeCloseTo((0.3 - vis.x) / vis.width, 4);
    expect(mappedEdge.height).toBeCloseTo(0.3, 5);

    // Reticle strictly inside black pillarbox has no video overlap and clamps away during drag
    expect(mapStageRectToVideoRect({ x: 0.0, y: 0.1, width: 0.08, height: 0.3 }, vis)).toBeNull();
    expect(createReticleFromDrag(0.01, 0.1, 0.08, 0.4, vis)).toBeNull();

    // Drag crossing from pillarbox into video snaps cleanly to video edge
    const clampedDrag = createReticleFromDrag(0.02, 0.1, 0.25, 0.4, vis)!;
    expect(clampedDrag.x).toBeCloseTo(vis.x, 5);
    expect(clampedDrag.x + clampedDrag.width).toBeCloseTo(0.25, 5);

    // Quarter-turn rotation swaps sample dimensions and narrows visible stage width
    const rotVis = computeVisibleVideoRect(980, 440, 1920, 1080, 90);
    expect(rotVis.height).toBeCloseTo(1, 5);
    expect(rotVis.width).toBeCloseTo((440 * (9 / 16)) / 980, 4);
    expect(computeSampleDimensions(1920, 1080, 0, 160)).toEqual({ width: 160, height: 90 });
    expect(computeSampleDimensions(1920, 1080, 90, 160)).toEqual({ width: 90, height: 160 });
    expect(computeSampleDimensions(640, 480, 0, 160)).toEqual({ width: 160, height: 120 });
  });

  it("computes higher sharpness on high-contrast edges than flat/blurred frames and scopes to ROI", () => {
    const flat = makeSolidFrame(40, 40, 128);
    const sharp = makeCheckerFrame(40, 40, 20, 235);
    const lowContrast = makeCheckerFrame(40, 40, 110, 145);

    const flatRes = analyzeFrameRegion(flat, 40, 40, null);
    const lowRes = analyzeFrameRegion(lowContrast, 40, 40, null);
    const sharpRes = analyzeFrameRegion(sharp, 40, 40, null);

    expect(flatRes.sharpness).toBe(0);
    expect(lowRes.sharpness).toBeGreaterThan(0);
    expect(sharpRes.sharpness).toBeGreaterThan(lowRes.sharpness * 10);

    // Half-frame split: left half black (0), right half white (255)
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

    const leftMetrics = analyzeFrameRegion(split, 40, 20, { x: 0, y: 0, width: 0.4, height: 1 });
    expect(leftMetrics.histogram.meanLumaPercent).toBeCloseTo(0, 1);
    expect(leftMetrics.histogram.isShadowClipped).toBe(true);
    expect(leftMetrics.histogram.isHighlightClipped).toBe(false);
    expect(leftMetrics.histogram.exposureStatus).toBe("under");

    const rightMetrics = analyzeFrameRegion(split, 40, 20, { x: 0.6, y: 0, width: 0.4, height: 1 });
    expect(rightMetrics.histogram.meanLumaPercent).toBeCloseTo(100, 1);
    expect(rightMetrics.histogram.isShadowClipped).toBe(false);
    expect(rightMetrics.histogram.isHighlightClipped).toBe(true);
    expect(rightMetrics.histogram.exposureStatus).toBe("over");

    const bothMetrics = analyzeFrameRegion(split, 40, 20, null);
    expect(bothMetrics.histogram.exposureStatus).toBe("both");
  });

  it("classifies real-world exposure accurately: catches limited-range & RGB overexposure without false-flagging normal dark-background scenes as under", () => {
    // 1. Normal indoor portrait: 15% dark hair/couch (luma 4), 82% well-lit face/wall midtones (luma 95..155), 3% sunlit rim (luma 233)
    const normalPortrait = new Uint8ClampedArray(100 * 10 * 4);
    for (let i = 0; i < 1000; i += 1) {
      const v = i < 150 ? 4 : i < 970 ? 95 + (i % 60) : 233;
      normalPortrait[i * 4] = v;
      normalPortrait[i * 4 + 1] = v;
      normalPortrait[i * 4 + 2] = v;
      normalPortrait[i * 4 + 3] = 255;
    }
    const normalRes = analyzeFrameRegion(normalPortrait, 100, 10, null);
    expect(normalRes.histogram.exposureStatus).toBe("ok");
    expect(normalRes.histogram.isShadowClipped).toBe(false);
    expect(normalRes.histogram.isHighlightClipped).toBe(false);
    // Midtone peak should NOT be squashed flat by the dark couch spike in bin 1
    const midtonePeak = Math.max(...normalRes.histogram.normalizedBins.slice(20, 45));
    expect(midtonePeak).toBe(1);

    // 2. Overexposed limited-range webcam frame (highlights clip around Y=232..234, ~12% blown out + bright washed midtones)
    const limitedOver = new Uint8ClampedArray(100 * 10 * 4);
    for (let i = 0; i < 1000; i += 1) {
      const v = i < 120 ? 233 : 140 + (i % 50);
      limitedOver[i * 4] = v;
      limitedOver[i * 4 + 1] = v;
      limitedOver[i * 4 + 2] = v;
      limitedOver[i * 4 + 3] = 255;
    }
    const limitedOverRes = analyzeFrameRegion(limitedOver, 100, 10, null);
    expect(limitedOverRes.histogram.isHighlightClipped).toBe(true);
    expect(limitedOverRes.histogram.exposureStatus).toBe("over");

    // 3. Single-channel warm sunlit skin blowout (R=244 clipped while BT.709 luma stays ~216)
    const warmBlown = makeSolidRgbFrame(40, 20, 244, 212, 160);
    const warmRes = analyzeFrameRegion(warmBlown, 40, 20, null);
    expect(warmRes.histogram.isHighlightClipped).toBe(true);
    expect(warmRes.histogram.exposureStatus).toBe("over");

    // 4. Genuinely underexposed dark scene (dim face + deep shadows, mean ~14%, p90 ~28%)
    const darkScene = new Uint8ClampedArray(100 * 10 * 4);
    for (let i = 0; i < 1000; i += 1) {
      const v = i < 300 ? 6 : 25 + (i % 45);
      darkScene[i * 4] = v;
      darkScene[i * 4 + 1] = v;
      darkScene[i * 4 + 2] = v;
      darkScene[i * 4 + 3] = 255;
    }
    const darkRes = analyzeFrameRegion(darkScene, 100, 10, null);
    expect(darkRes.histogram.exposureStatus).toBe("under");

    expect(classifyExposureStatus({ meanLumaPercent: 36, medianLumaPercent: 38, p90LumaPercent: 64, shadowClipPercent: 14, highlightClipPercent: 3.5 })).toBe(
      "ok",
    );
    expect(classifyExposureStatus({ meanLumaPercent: 16, medianLumaPercent: 17, p90LumaPercent: 34, shadowClipPercent: 24, highlightClipPercent: 0 })).toBe(
      "under",
    );
    expect(classifyExposureStatus({ meanLumaPercent: 62, medianLumaPercent: 70, p90LumaPercent: 87, shadowClipPercent: 2.5, highlightClipPercent: 9.8 })).toBe(
      "over",
    );
  });

  it("generates exact hardware-interval slider ticks and maps vertical drag accurately", () => {
    // 11 exact discrete hardware steps (0, 5, 10, ..., 50)
    const discreteRange = { min: 0, max: 50, step: 5 };
    const discreteTicks = computeSliderTicks(discreteRange, 48);
    expect(discreteTicks).toHaveLength(11);
    expect(discreteTicks.map((t) => t.value)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50]);
    expect(discreteTicks[0].major).toBe(true);
    expect(discreteTicks[discreteTicks.length - 1].major).toBe(true);

    // High-resolution range (exposureTime 3..2047 step 1) downsamples cleanly on exact step multiples and keeps endpoints
    const wideRange = { min: 3, max: 2047, step: 1 };
    const wideTicks = computeSliderTicks(wideRange, 40);
    expect(wideTicks.length).toBeLessThanOrEqual(42);
    expect(wideTicks[0].value).toBe(3);
    expect(wideTicks[wideTicks.length - 1].value).toBe(2047);

    // Vertical drag: top (0) -> max, bottom (1) -> min, middle (0.5) -> midpoint snapped to step
    expect(verticalPositionToRangeValue(0, discreteRange)).toBe(50);
    expect(verticalPositionToRangeValue(1, discreteRange)).toBe(0);
    expect(verticalPositionToRangeValue(0.5, discreteRange)).toBe(25);
    expect(rangeValueToVerticalRatio(25, discreteRange)).toBeCloseTo(0.5, 5);

    expect(formatExposureValue("exposureTime", 78)).toBe("7.8 ms");
    expect(formatExposureValue("exposureTime", 250)).toBe("25 ms");
    expect(formatExposureValue("exposureCompensation", -1.5)).toBe("-1.5 EV");
    expect(formatFocusValue(25)).toBe("25");
    expect(formatFocusValue(1.25)).toBe("1.25");
  });

  it("tracks focus slider adjustment divider markers across drags, pauses, discrete clicks, and rolling history", () => {
    let tracker = createFocusMarkerTracker();
    let history = [] as ReturnType<typeof pushSharpnessSample>["history"];

    // No-op press on the same focus value does not drop a divider
    const noop = recordFocusSliderAdjustment(tracker, 25, 25, 100, { isNewGesture: true });
    expect(noop.changed).toBe(false);
    expect(noop.marked).toBe(false);
    tracker = noop.tracker;

    // First real focus move in a drag drops a divider and attaches it to the next sharpness sample
    const first = recordFocusSliderAdjustment(tracker, 25, 30, 120, { isNewGesture: true });
    expect(first.changed).toBe(true);
    expect(first.marked).toBe(true);
    tracker = first.tracker;

    let pushed = pushSharpnessSample(history, 1200, tracker, 4);
    history = pushed.history;
    tracker = pushed.tracker;
    expect(history).toEqual([{ sharpness: 1200, focusMarker: true }]);
    expect(tracker.pendingMarker).toBe(false);

    // Continued rapid drag steps within the gesture gap coalesce (no cluttered consecutive dividers)
    const dragStep = recordFocusSliderAdjustment(tracker, 30, 35, 200, { isNewGesture: false });
    expect(dragStep.changed).toBe(true);
    expect(dragStep.marked).toBe(false);
    tracker = dragStep.tracker;

    pushed = pushSharpnessSample(history, 1800, tracker, 4);
    history = pushed.history;
    tracker = pushed.tracker;
    expect(history[1]).toEqual({ sharpness: 1800, focusMarker: false });

    // Pausing >= 300ms while holding (or scrolling again) drops a fresh divider
    const afterPause = recordFocusSliderAdjustment(tracker, 35, 40, 520, { isNewGesture: false });
    expect(afterPause.marked).toBe(true);
    tracker = afterPause.tracker;

    pushed = pushSharpnessSample(history, 2400, tracker, 4);
    history = pushed.history;
    tracker = pushed.tracker;
    expect(history[2]).toEqual({ sharpness: 2400, focusMarker: true });

    // A separate new click shortly after still marks the new adjustment start
    const newClick = recordFocusSliderAdjustment(tracker, 40, 35, 620, { isNewGesture: true });
    expect(newClick.marked).toBe(true);
    tracker = newClick.tracker;

    pushed = pushSharpnessSample(history, 2100, tracker, 4);
    history = pushed.history;
    tracker = pushed.tracker;

    // Rolling limit trims oldest sample and its divider off the left edge cleanly
    pushed = pushSharpnessSample(history, 2050, tracker, 4);
    history = pushed.history;
    expect(history).toEqual([
      { sharpness: 1800, focusMarker: false },
      { sharpness: 2400, focusMarker: true },
      { sharpness: 2100, focusMarker: true },
      { sharpness: 2050, focusMarker: false },
    ]);
  });
});
