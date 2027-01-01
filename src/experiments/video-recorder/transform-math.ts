import type { RotationDeg, VideoTransform } from "./camera-types";

export interface Dimensions {
  readonly width: number;
  readonly height: number;
}

export interface CanvasTransformSpec {
  readonly outWidth: number;
  readonly outHeight: number;
  readonly translateX: number;
  readonly translateY: number;
  readonly rotateRad: number;
  readonly scaleX: 1 | -1;
  readonly scaleY: 1 | -1;
  readonly drawX: number;
  readonly drawY: number;
}

export const DEFAULT_TRANSFORM: VideoTransform = {
  flipH: false,
  flipV: false,
  rotationDeg: 0,
};

export function normalizeRotation(degrees: number): RotationDeg {
  const normalized = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export function rotateTransform(transform: VideoTransform, deltaDeg: -90 | 90): VideoTransform {
  return {
    ...transform,
    rotationDeg: normalizeRotation(transform.rotationDeg + deltaDeg),
  };
}

export function toggleFlipH(transform: VideoTransform): VideoTransform {
  return { ...transform, flipH: !transform.flipH };
}

export function toggleFlipV(transform: VideoTransform): VideoTransform {
  return { ...transform, flipV: !transform.flipV };
}

export function isQuarterTurn(rotationDeg: RotationDeg): boolean {
  return rotationDeg === 90 || rotationDeg === 270;
}

export function isIdentityTransform(transform: VideoTransform): boolean {
  return !transform.flipH && !transform.flipV && transform.rotationDeg === 0;
}

export function computeTransformedDimensions(width: number, height: number, rotationDeg: RotationDeg): Dimensions {
  const safeW = Math.max(0, Math.round(width));
  const safeH = Math.max(0, Math.round(height));
  if (isQuarterTurn(rotationDeg)) {
    return { width: safeH, height: safeW };
  }
  return { width: safeW, height: safeH };
}

/**
 * Computes the uniform CSS scale factor needed so a video rendered with
 * `object-fit: contain` inside `(containerWidth, containerHeight)` stays
 * completely inside the viewport without clipping after rotation.
 */
export function computePreviewScale(
  videoWidth: number,
  videoHeight: number,
  containerWidth: number,
  containerHeight: number,
  rotationDeg: RotationDeg,
): number {
  if (!isQuarterTurn(rotationDeg)) return 1;
  if (videoWidth <= 0 || videoHeight <= 0) return 1;

  const videoAspect = videoWidth / videoHeight;

  if (containerWidth <= 0 || containerHeight <= 0) {
    return Math.min(videoAspect, 1 / videoAspect);
  }

  const containerAspect = containerWidth / containerHeight;
  const displayedWidth = videoAspect >= containerAspect ? containerWidth : containerHeight * videoAspect;
  const displayedHeight = videoAspect >= containerAspect ? containerWidth / videoAspect : containerHeight;

  if (displayedWidth <= 0 || displayedHeight <= 0) return 1;

  const rotatedWidth = displayedHeight;
  const rotatedHeight = displayedWidth;
  return Math.min(containerWidth / rotatedWidth, containerHeight / rotatedHeight);
}

/**
 * Builds CSS `transform` using canonical flip-then-rotate semantics:
 * in CSS right-to-left evaluation, `scaleX`/`scaleY` apply first, then `rotate`,
 * then uniform `scale` to keep 90/270 rotated video inside its box.
 */
export function buildCssTransform(transform: VideoTransform, previewScale = 1): string {
  const parts: string[] = [];

  if (Math.abs(previewScale - 1) > 0.0005) {
    parts.push(`scale(${Number(previewScale.toFixed(4))})`);
  }
  if (transform.rotationDeg !== 0) {
    parts.push(`rotate(${transform.rotationDeg}deg)`);
  }
  if (transform.flipH) {
    parts.push("scaleX(-1)");
  }
  if (transform.flipV) {
    parts.push("scaleY(-1)");
  }

  return parts.length === 0 ? "none" : parts.join(" ");
}

/**
 * Returns the exact 2D canvas operation parameters matching `buildCssTransform`
 * and `buildFfmpegFilter` (flip source first, then rotate around center).
 * Apply on ctx in order: translate -> rotate -> scale -> drawImage(src, drawX, drawY, srcW, srcH).
 */
export function computeCanvasTransformSpec(srcWidth: number, srcHeight: number, transform: VideoTransform): CanvasTransformSpec {
  const { width: outWidth, height: outHeight } = computeTransformedDimensions(srcWidth, srcHeight, transform.rotationDeg);
  return {
    outWidth,
    outHeight,
    translateX: outWidth / 2,
    translateY: outHeight / 2,
    rotateRad: (transform.rotationDeg * Math.PI) / 180,
    scaleX: transform.flipH ? -1 : 1,
    scaleY: transform.flipV ? -1 : 1,
    drawX: -srcWidth / 2,
    drawY: -srcHeight / 2,
  };
}

/**
 * Generates a pixel-exact, minimal ffmpeg `-vf` filter graph matching the
 * canonical flip-then-rotate transform semantics. Returns `null` for identity.
 */
export function buildFfmpegFilter(transform: VideoTransform): string | null {
  const { flipH, flipV, rotationDeg } = transform;

  if (rotationDeg === 0) {
    return joinFilters([flipH ? "hflip" : null, flipV ? "vflip" : null]);
  }

  if (rotationDeg === 180) {
    // 180deg = hflip + vflip, which commutes with flipH and flipV
    const netFlipH = !flipH;
    const netFlipV = !flipV;
    return joinFilters([netFlipH ? "hflip" : null, netFlipV ? "vflip" : null]);
  }

  if (rotationDeg === 90) {
    if (flipH && flipV) return "transpose=2";
    return joinFilters([flipH ? "hflip" : null, flipV ? "vflip" : null, "transpose=1"]);
  }

  // rotationDeg === 270
  if (flipH && flipV) return "transpose=1";
  return joinFilters([flipH ? "hflip" : null, flipV ? "vflip" : null, "transpose=2"]);
}

export function formatTransformSummary(transform: VideoTransform): string {
  const tags: string[] = [];
  if (transform.flipH) tags.push("Flip H");
  if (transform.flipV) tags.push("Flip V");
  if (transform.rotationDeg !== 0) tags.push(`Rot ${transform.rotationDeg}°`);
  return tags.length === 0 ? "None" : tags.join(" · ");
}

function joinFilters(items: readonly (string | null)[]): string | null {
  const active = items.filter((item): item is string => item !== null);
  return active.length === 0 ? null : active.join(",");
}
