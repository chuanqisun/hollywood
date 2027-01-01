import { clampRangeValue } from "./camera-constraints";
import { computePreviewFitScale } from "./transform";
import type { RangeSpec, RotationDegrees } from "./types";

export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type ExposureStatus = "under" | "ok" | "over" | "both";

export interface HistogramMetrics {
  readonly bins: readonly number[];
  readonly normalizedBins: readonly number[];
  readonly meanLumaPercent: number;
  readonly medianLumaPercent: number;
  readonly p90LumaPercent: number;
  readonly shadowClipPercent: number;
  readonly highlightClipPercent: number;
  readonly isShadowClipped: boolean;
  readonly isHighlightClipped: boolean;
  readonly exposureStatus: ExposureStatus;
}

export interface MeteringSnapshot {
  readonly sharpness: number;
  readonly histogram: HistogramMetrics;
}

export interface SliderTick {
  readonly value: number;
  readonly ratio: number;
  readonly major: boolean;
}

export interface SharpnessSample {
  readonly sharpness: number;
  readonly focusMarker: boolean;
}

export interface FocusMarkerTracker {
  readonly lastMoveAtMs: number;
  readonly pendingMarker: boolean;
}

export const FOCUS_GESTURE_GAP_MS = 300;

export const FULL_NORMALIZED_RECT: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };
export const MIN_RETICLE_SIZE = 0.06;

/**
 * Near-black threshold (0..255). Catches crushed shadows across both full-range (0..255)
 * and limited-range video signals.
 */
export const SHADOW_CLIP_LUMA = 12;

/**
 * Highlight clipping thresholds (0..255).
 * Many UVC webcams & BT.709 limited-range pipelines cap blown-out white around 232-235 (~91%),
 * and warm sunlit highlights clip individual RGB channels (e.g. R) before weighted BT.709 luma.
 */
export const HIGHLIGHT_CLIP_LUMA = 230;
export const HIGHLIGHT_CLIP_CHANNEL = 234;

export const HIGHLIGHT_CLIP_WARNING_PERCENT = 5;
export const SHADOW_CLIP_WARNING_PERCENT = 38;
export const UNDEREXPOSED_MEAN_LUMA = 21;
export const OVEREXPOSED_MEAN_LUMA = 72;

export function classifyExposureStatus(params: {
  readonly meanLumaPercent: number;
  readonly medianLumaPercent: number;
  readonly p90LumaPercent: number;
  readonly shadowClipPercent: number;
  readonly highlightClipPercent: number;
}): ExposureStatus {
  const isOver =
    params.highlightClipPercent >= HIGHLIGHT_CLIP_WARNING_PERCENT ||
    params.meanLumaPercent >= OVEREXPOSED_MEAN_LUMA ||
    (params.p90LumaPercent >= 86 && params.meanLumaPercent >= 58);

  const isUnder =
    params.meanLumaPercent <= UNDEREXPOSED_MEAN_LUMA ||
    (params.medianLumaPercent <= 17 && params.p90LumaPercent <= 48) ||
    (params.shadowClipPercent >= SHADOW_CLIP_WARNING_PERCENT && params.p90LumaPercent <= 62) ||
    params.shadowClipPercent >= 45;

  if (isUnder && isOver) return "both";
  if (isOver) return "over";
  if (isUnder) return "under";
  return "ok";
}

export function isManualAssistMode(focusMode?: string, exposureMode?: string): boolean {
  return focusMode === "manual" || exposureMode === "manual";
}

/**
 * Computes the normalized `[0..1]` rectangle occupied by the rendered `<video>` inside
 * `.preview-stage` (accounting for CSS `object-fit: contain`, rotation, and fit scaling).
 */
export function computeVisibleVideoRect(
  stageWidth: number,
  stageHeight: number,
  videoWidth: number,
  videoHeight: number,
  rotation: RotationDegrees = 0,
): NormalizedRect {
  if (stageWidth <= 0 || stageHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return FULL_NORMALIZED_RECT;
  }
  const stageAspect = stageWidth / stageHeight;
  const videoAspect = videoWidth / videoHeight;
  const unrotW = videoAspect > stageAspect ? stageWidth : stageHeight * videoAspect;
  const unrotH = videoAspect > stageAspect ? stageWidth / videoAspect : stageHeight;
  const fit = computePreviewFitScale(stageWidth, stageHeight, videoWidth, videoHeight, rotation);
  const isQuarterTurn = rotation === 90 || rotation === 270;
  const visW = (isQuarterTurn ? unrotH : unrotW) * fit;
  const visH = (isQuarterTurn ? unrotW : unrotH) * fit;
  const width = clamp01(visW / stageWidth);
  const height = clamp01(visH / stageHeight);
  return {
    x: clamp01((1 - width) / 2),
    y: clamp01((1 - height) / 2),
    width,
    height,
  };
}

/**
 * Computes aspect-matched offscreen sampling dimensions for the oriented video frame
 * (so the sampling buffer contains 100% real video pixels and zero black pillarboxes/letterboxes).
 */
export function computeSampleDimensions(
  videoWidth: number,
  videoHeight: number,
  rotation: RotationDegrees = 0,
  maxDimension = 160,
): { readonly width: number; readonly height: number } {
  const safeMax = Math.max(16, Math.round(maxDimension));
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { width: safeMax, height: Math.max(16, Math.round((safeMax * 9) / 16)) };
  }
  const isQuarterTurn = rotation === 90 || rotation === 270;
  const orientedW = isQuarterTurn ? videoHeight : videoWidth;
  const orientedH = isQuarterTurn ? videoWidth : videoHeight;
  if (orientedW >= orientedH) {
    return {
      width: safeMax,
      height: Math.max(16, Math.round((safeMax * orientedH) / orientedW)),
    };
  }
  return {
    width: Math.max(16, Math.round((safeMax * orientedW) / orientedH)),
    height: safeMax,
  };
}

/**
 * Maps a stage-normalized reticle rect onto video-content-normalized `[0..1]` coordinates,
 * clipping away any overlap with black pillarboxes or letterboxes.
 * Returns `null` when `stageRect` is null (meaning full video frame) or when there is no overlap.
 */
export function mapStageRectToVideoRect(stageRect: NormalizedRect | null, visibleVideoRect: NormalizedRect): NormalizedRect | null {
  if (!stageRect) return null;
  if (visibleVideoRect.width <= 0 || visibleVideoRect.height <= 0) return null;

  const left = Math.max(stageRect.x, visibleVideoRect.x);
  const top = Math.max(stageRect.y, visibleVideoRect.y);
  const right = Math.min(stageRect.x + stageRect.width, visibleVideoRect.x + visibleVideoRect.width);
  const bottom = Math.min(stageRect.y + stageRect.height, visibleVideoRect.y + visibleVideoRect.height);
  if (right <= left || bottom <= top) return null;

  return {
    x: clamp01((left - visibleVideoRect.x) / visibleVideoRect.width),
    y: clamp01((top - visibleVideoRect.y) / visibleVideoRect.height),
    width: clamp01((right - left) / visibleVideoRect.width),
    height: clamp01((bottom - top) / visibleVideoRect.height),
  };
}

export function createReticleFromDrag(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  bounds: NormalizedRect = FULL_NORMALIZED_RECT,
): NormalizedRect | null {
  const minX = clamp01(bounds.x);
  const minY = clamp01(bounds.y);
  const maxX = clamp01(bounds.x + bounds.width);
  const maxY = clamp01(bounds.y + bounds.height);

  const x1 = clampRange(startX, minX, maxX);
  const y1 = clampRange(startY, minY, maxY);
  const x2 = clampRange(endX, minX, maxX);
  const y2 = clampRange(endY, minY, maxY);
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  if (width < MIN_RETICLE_SIZE || height < MIN_RETICLE_SIZE) {
    return null;
  }
  return { x, y, width, height };
}

export function moveReticle(rect: NormalizedRect, deltaX: number, deltaY: number, bounds: NormalizedRect = FULL_NORMALIZED_RECT): NormalizedRect {
  const minX = clamp01(bounds.x);
  const minY = clamp01(bounds.y);
  const maxX = clamp01(bounds.x + bounds.width);
  const maxY = clamp01(bounds.y + bounds.height);
  const width = Math.min(rect.width, Math.max(0, maxX - minX));
  const height = Math.min(rect.height, Math.max(0, maxY - minY));
  const x = clampRange(rect.x + deltaX, minX, Math.max(minX, maxX - width));
  const y = clampRange(rect.y + deltaY, minY, Math.max(minY, maxY - height));
  return { x, y, width, height };
}

export function resizeReticle(rect: NormalizedRect, nextRight: number, nextBottom: number, bounds: NormalizedRect = FULL_NORMALIZED_RECT): NormalizedRect {
  const maxX = clamp01(bounds.x + bounds.width);
  const maxY = clamp01(bounds.y + bounds.height);
  const clampedRight = clampRange(nextRight, Math.min(maxX, rect.x + MIN_RETICLE_SIZE), maxX);
  const clampedBottom = clampRange(nextBottom, Math.min(maxY, rect.y + MIN_RETICLE_SIZE), maxY);
  return {
    x: rect.x,
    y: rect.y,
    width: Math.max(0, clampedRight - rect.x),
    height: Math.max(0, clampedBottom - rect.y),
  };
}

export function normalizedRectToPixelRect(rect: NormalizedRect | null, frameWidth: number, frameHeight: number): PixelRect {
  const w = Math.max(1, Math.floor(frameWidth));
  const h = Math.max(1, Math.floor(frameHeight));
  if (!rect) {
    return { x: 0, y: 0, width: w, height: h };
  }
  const x = Math.min(w - 1, Math.max(0, Math.floor(rect.x * w)));
  const y = Math.min(h - 1, Math.max(0, Math.floor(rect.y * h)));
  const right = Math.min(w, Math.max(x + 1, Math.ceil((rect.x + rect.width) * w)));
  const bottom = Math.min(h, Math.max(y + 1, Math.ceil((rect.y + rect.height) * h)));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Computes edge-contrast sharpness (Laplacian energy) and a luminance histogram
 * over an RGBA frame buffer, scoped to `rect` (or full frame when `rect` is null).
 */
export function analyzeFrameRegion(
  rgba: Uint8ClampedArray,
  frameWidth: number,
  frameHeight: number,
  rect: NormalizedRect | null,
  binCount = 64,
): MeteringSnapshot {
  const region = normalizedRectToPixelRect(rect, frameWidth, frameHeight);
  const w = Math.max(1, Math.floor(frameWidth));
  const bins = new Array<number>(binCount).fill(0);
  const luma256 = new Uint32Array(256);

  let pixelCount = 0;
  let lumaSum = 0;
  let shadowClipped = 0;
  let highlightClipped = 0;

  // Build compact luma plane for the ROI so Laplacian evaluation stays branch-free and fast
  const roiW = region.width;
  const roiH = region.height;
  const luma = new Float32Array(roiW * roiH);

  for (let ry = 0; ry < roiH; ry += 1) {
    const sy = region.y + ry;
    const rowOffset = sy * w;
    for (let rx = 0; rx < roiW; rx += 1) {
      const idx = (rowOffset + region.x + rx) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const maxChannel = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
      luma[ry * roiW + rx] = yVal;

      pixelCount += 1;
      lumaSum += yVal;
      const yInt = Math.min(255, Math.max(0, Math.round(yVal)));
      luma256[yInt] += 1;

      if (yVal <= SHADOW_CLIP_LUMA) shadowClipped += 1;
      if (yVal >= HIGHLIGHT_CLIP_LUMA || maxChannel >= HIGHLIGHT_CLIP_CHANNEL) highlightClipped += 1;

      const bin = Math.min(binCount - 1, Math.max(0, Math.floor((yVal / 256) * binCount)));
      bins[bin] += 1;
    }
  }

  // Normalize histogram bars against interior midtone peak when interior tones exist,
  // preventing a single black-background or clipped-window edge spike from squashing midtones flat.
  const shadowEndBin = Math.min(binCount - 1, Math.floor((SHADOW_CLIP_LUMA / 256) * binCount) + 1);
  const highlightStartBin = Math.max(shadowEndBin, Math.floor((HIGHLIGHT_CLIP_LUMA / 256) * binCount));
  let maxBin = 0;
  let interiorMax = 0;
  let interiorCount = 0;
  for (let i = 0; i < binCount; i += 1) {
    const count = bins[i];
    if (count > maxBin) maxBin = count;
    if (i >= shadowEndBin && i < highlightStartBin) {
      interiorCount += count;
      if (count > interiorMax) interiorMax = count;
    }
  }
  const scaleRef = interiorCount >= pixelCount * 0.15 && interiorMax > 0 ? interiorMax : maxBin;
  const normalizedBins = bins.map((count) => (scaleRef > 0 ? Math.min(1, count / scaleRef) : 0));

  const meanLumaPercent = pixelCount > 0 ? (lumaSum / (pixelCount * 255)) * 100 : 0;
  const medianLumaPercent = percentileFromLuma256(luma256, pixelCount, 0.5);
  const p90LumaPercent = percentileFromLuma256(luma256, pixelCount, 0.9);
  const shadowClipPercent = pixelCount > 0 ? (shadowClipped / pixelCount) * 100 : 0;
  const highlightClipPercent = pixelCount > 0 ? (highlightClipped / pixelCount) * 100 : 0;

  // Discrete 4-neighbor Laplacian energy (mean squared response) inside ROI
  let lapEnergySum = 0;
  let lapCount = 0;
  if (roiW >= 3 && roiH >= 3) {
    for (let ry = 1; ry < roiH - 1; ry += 1) {
      const row = ry * roiW;
      for (let rx = 1; rx < roiW - 1; rx += 1) {
        const i = row + rx;
        const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - roiW] - luma[i + roiW];
        lapEnergySum += lap * lap;
        lapCount += 1;
      }
    }
  } else if (roiW >= 2 || roiH >= 2) {
    // Tiny ROI fallback: 1D adjacent differences
    for (let i = 1; i < luma.length; i += 1) {
      const d = luma[i] - luma[i - 1];
      lapEnergySum += d * d;
      lapCount += 1;
    }
  }

  const sharpness = lapCount > 0 ? Math.round(lapEnergySum / lapCount) : 0;

  const isShadowClipped = shadowClipPercent >= SHADOW_CLIP_WARNING_PERCENT;
  const isHighlightClipped = highlightClipPercent >= HIGHLIGHT_CLIP_WARNING_PERCENT;
  const exposureStatus = classifyExposureStatus({
    meanLumaPercent,
    medianLumaPercent,
    p90LumaPercent,
    shadowClipPercent,
    highlightClipPercent,
  });

  return {
    sharpness,
    histogram: {
      bins,
      normalizedBins,
      meanLumaPercent,
      medianLumaPercent,
      p90LumaPercent,
      shadowClipPercent,
      highlightClipPercent,
      isShadowClipped,
      isHighlightClipped,
      exposureStatus,
    },
  };
}

/**
 * Generates vertical slider ticks aligned strictly to real hardware step intervals.
 * When the hardware exposes <= `maxTicks` discrete steps, every exact interval gets a tick;
 * otherwise ticks stride by an integer multiple of `range.step` while always including min & max.
 */
export function computeSliderTicks(range: RangeSpec, maxTicks = 48): readonly SliderTick[] {
  const span = range.max - range.min;
  if (!Number.isFinite(span) || span <= 0) {
    return [{ value: range.min, ratio: 0, major: true }];
  }

  const safeStep = range.step > 0 ? range.step : span / 10;
  const totalSteps = Math.max(1, Math.round(span / safeStep));
  const stride = totalSteps <= maxTicks ? 1 : Math.ceil(totalSteps / maxTicks);
  const tickCount = Math.floor(totalSteps / stride);
  const majorEvery = tickCount >= 20 ? 5 : tickCount >= 8 ? 4 : 2;

  const ticks: SliderTick[] = [];
  let idx = 0;
  for (let stepIdx = 0; stepIdx <= totalSteps; stepIdx += stride) {
    const rawVal = range.min + stepIdx * safeStep;
    const value = clampRangeValue(rawVal, range);
    const ratio = (value - range.min) / span;
    ticks.push({
      value,
      ratio: clamp01(ratio),
      major: idx === 0 || stepIdx + stride > totalSteps || idx % majorEvery === 0,
    });
    idx += 1;
  }

  // Ensure exact max endpoint tick is always marked
  const last = ticks[ticks.length - 1];
  if (!last || Math.abs(last.value - range.max) > safeStep * 0.25) {
    ticks.push({ value: range.max, ratio: 1, major: true });
  } else if (!last.major) {
    ticks[ticks.length - 1] = { ...last, major: true };
  }

  return ticks;
}

/**
 * Maps a normalized vertical pointer position (`0` = top = max, `1` = bottom = min)
 * onto the nearest valid hardware step in `range`.
 */
export function verticalPositionToRangeValue(normalizedYFromTop: number, range: RangeSpec): number {
  const ratioFromBottom = 1 - clamp01(normalizedYFromTop);
  const raw = range.min + ratioFromBottom * (range.max - range.min);
  return clampRangeValue(raw, range);
}

export function rangeValueToVerticalRatio(value: number, range: RangeSpec): number {
  const span = range.max - range.min;
  if (!Number.isFinite(span) || span <= 0) return 0;
  return clamp01((value - range.min) / span);
}

export function formatExposureValue(key: "exposureTime" | "exposureCompensation", value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (key === "exposureTime") {
    // WebRTC / ImageCapture exposureTime is in 100-microsecond units (10 = 1.0 ms)
    const ms = value / 10;
    return ms >= 10 ? `${ms.toFixed(0)} ms` : `${ms.toFixed(1)} ms`;
  }
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)} EV`;
}

export function formatFocusValue(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function createFocusMarkerTracker(): FocusMarkerTracker {
  return {
    lastMoveAtMs: Number.NEGATIVE_INFINITY,
    pendingMarker: false,
  };
}

/**
 * Records a user focus slider adjustment. Drops a vertical divider marker at the start
 * of each distinct gesture (or after pausing >= `FOCUS_GESTURE_GAP_MS` during a sustained
 * drag or wheel burst) while ignoring no-op moves that stay on the same hardware step.
 */
export function recordFocusSliderAdjustment(
  tracker: FocusMarkerTracker,
  previousValue: number | undefined,
  nextValue: number,
  nowMs: number,
  options?: { readonly isNewGesture?: boolean },
): { readonly tracker: FocusMarkerTracker; readonly changed: boolean; readonly marked: boolean } {
  if (previousValue === nextValue) {
    return { tracker, changed: false, marked: false };
  }
  const shouldMark = Boolean(options?.isNewGesture) || nowMs - tracker.lastMoveAtMs >= FOCUS_GESTURE_GAP_MS;
  return {
    tracker: {
      lastMoveAtMs: nowMs,
      pendingMarker: tracker.pendingMarker || shouldMark,
    },
    changed: true,
    marked: shouldMark,
  };
}

export function pushSharpnessSample(
  history: readonly SharpnessSample[],
  sharpness: number,
  tracker: FocusMarkerTracker,
  limit: number,
): { readonly history: readonly SharpnessSample[]; readonly tracker: FocusMarkerTracker } {
  const safeLimit = Math.max(1, Math.floor(limit));
  const next = [...history, { sharpness, focusMarker: tracker.pendingMarker }];
  const trimmed = next.length > safeLimit ? next.slice(next.length - safeLimit) : next;
  return {
    history: trimmed,
    tracker: tracker.pendingMarker ? { ...tracker, pendingMarker: false } : tracker,
  };
}

export function pickAutoModeOption(options?: readonly string[]): string {
  if (!options || options.length === 0) return "continuous";
  if (options.includes("continuous")) return "continuous";
  if (options.includes("auto")) return "auto";
  if (options.includes("single-shot")) return "single-shot";
  return options[0];
}

function percentileFromLuma256(counts: Uint32Array, total: number, q: number): number {
  if (total <= 0) return 0;
  const target = Math.max(1, Math.ceil(total * q));
  let acc = 0;
  for (let i = 0; i < 256; i += 1) {
    acc += counts[i];
    if (acc >= target) {
      return (i / 255) * 100;
    }
  }
  return 100;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

function clampRange(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}
