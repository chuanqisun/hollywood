import type { RotationDegrees, TransformState } from "./types";

export const DEFAULT_TRANSFORM: TransformState = {
  flipH: false,
  flipV: false,
  rotation: 0,
};

export function normalizeRotation(degrees: number): RotationDegrees {
  const normalized = ((degrees % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export function rotateTransform(transform: TransformState, delta: -90 | 90): TransformState {
  return {
    ...transform,
    rotation: normalizeRotation(transform.rotation + delta),
  };
}

export function toggleFlipH(transform: TransformState): TransformState {
  return { ...transform, flipH: !transform.flipH };
}

export function toggleFlipV(transform: TransformState): TransformState {
  return { ...transform, flipV: !transform.flipV };
}

export function resetTransform(): TransformState {
  return { ...DEFAULT_TRANSFORM };
}

export function isIdentityTransform(transform: TransformState): boolean {
  return !transform.flipH && !transform.flipV && transform.rotation === 0;
}

export function getRotatedDimensions(width: number, height: number, rotation: RotationDegrees): { readonly width: number; readonly height: number } {
  if (rotation === 90 || rotation === 270) {
    return { width: height, height: width };
  }
  return { width, height };
}

/**
 * Computes a uniform scale factor so a video rendered with `object-fit: contain`
 * inside a container of `(containerWidth, containerHeight)` never clips when rotated 90° or 270°.
 */
export function computePreviewFitScale(
  videoWidth: number,
  videoHeight: number,
  containerWidth: number,
  containerHeight: number,
  rotation: RotationDegrees,
): number {
  if (rotation === 0 || rotation === 180) return 1;
  if (videoWidth <= 0 || videoHeight <= 0) return 1;
  if (containerWidth <= 0 || containerHeight <= 0) {
    return Math.min(videoWidth / videoHeight, videoHeight / videoWidth);
  }

  const videoAspect = videoWidth / videoHeight;
  const containerAspect = containerWidth / containerHeight;

  const drawnWidth = videoAspect > containerAspect ? containerWidth : containerHeight * videoAspect;
  const drawnHeight = videoAspect > containerAspect ? containerWidth / videoAspect : containerHeight;

  if (drawnWidth <= 0 || drawnHeight <= 0) return 1;

  // After 90°/270° rotation, width becomes drawnHeight and height becomes drawnWidth.
  return Math.min(containerWidth / drawnHeight, containerHeight / drawnWidth);
}

/**
 * Builds the CSS `transform` value matching Canvas draw order:
 * coordinates are rotated first, then flipped in screen space, then uniformly scaled to fit.
 */
export function buildCssTransform(transform: TransformState, fitScale = 1): string {
  const safeScale = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;
  const sx = (transform.flipH ? -1 : 1) * safeScale;
  const sy = (transform.flipV ? -1 : 1) * safeScale;

  if (isIdentityTransform(transform) && Math.abs(safeScale - 1) < 1e-6) {
    return "none";
  }

  const parts: string[] = [];
  if (Math.abs(sx - 1) >= 1e-6 || Math.abs(sy - 1) >= 1e-6) {
    parts.push(`scale(${formatScale(sx)}, ${formatScale(sy)})`);
  }
  if (transform.rotation !== 0) {
    parts.push(`rotate(${transform.rotation}deg)`);
  }
  return parts.length > 0 ? parts.join(" ") : "none";
}

export function formatTransformSummary(transform: TransformState): string {
  if (isIdentityTransform(transform)) return "None";
  const parts: string[] = [];
  if (transform.rotation !== 0) parts.push(`${transform.rotation}°`);
  if (transform.flipH) parts.push("Flip H");
  if (transform.flipV) parts.push("Flip V");
  return parts.join(" · ");
}

/**
 * Applies the exact same transform order as `buildCssTransform` to a 2D canvas context
 * and draws the source image centered on the rotated output canvas.
 */
export function drawTransformedSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  transform: TransformState,
): { readonly width: number; readonly height: number } {
  const out = getRotatedDimensions(sourceWidth, sourceHeight, transform.rotation);
  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  ctx.scale(transform.flipH ? -1 : 1, transform.flipV ? -1 : 1);
  if (transform.rotation !== 0) {
    ctx.rotate((transform.rotation * Math.PI) / 180);
  }
  ctx.drawImage(source, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
  ctx.restore();
  return out;
}

function formatScale(value: number): string {
  return Number(value.toFixed(4)).toString();
}
