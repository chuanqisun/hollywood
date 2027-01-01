import type { PreviewTransform, RotationDegrees } from "./types";

export const IDENTITY_TRANSFORM: PreviewTransform = {
  flipH: false,
  flipV: false,
  rotate: 0,
};

export interface PreviewTransformCssResult {
  readonly transform: string;
  readonly scaleToFit: number;
  readonly isQuarterTurn: boolean;
}

export function isIdentityTransform(transform: PreviewTransform): boolean {
  return !transform.flipH && !transform.flipV && transform.rotate === 0;
}

export function isQuarterTurn(rotate: RotationDegrees): boolean {
  return rotate === 90 || rotate === 270;
}

export function rotateClockwise(rotate: RotationDegrees): RotationDegrees {
  const next = (rotate + 90) % 360;
  return next as RotationDegrees;
}

export function computeTransformedDimensions(width: number, height: number, transform: PreviewTransform): { readonly width: number; readonly height: number } {
  const safeW = Math.max(0, Math.round(width));
  const safeH = Math.max(0, Math.round(height));
  if (isQuarterTurn(transform.rotate)) {
    return { width: safeH, height: safeW };
  }
  return { width: safeW, height: safeH };
}

/**
 * Computes scale factor needed so a 90°/270° rotated <video> with `object-fit: contain`
 * fits cleanly inside a container of aspect ratio `containerAspect` without clipping.
 */
export function computeQuarterTurnFitScale(videoWidth: number, videoHeight: number, containerAspect = 16 / 9): number {
  if (videoWidth <= 0 || videoHeight <= 0 || containerAspect <= 0) return 1;

  const videoAspect = videoWidth / videoHeight;
  let paintedWidth: number;
  let paintedHeight: number;

  if (videoAspect >= containerAspect) {
    paintedWidth = containerAspect;
    paintedHeight = containerAspect / videoAspect;
  } else {
    paintedWidth = videoAspect;
    paintedHeight = 1;
  }

  // After 90°/270° rotation, rendered bounding box is paintedHeight wide by paintedWidth tall.
  const fitByWidth = containerAspect / paintedHeight;
  const fitByHeight = 1 / paintedWidth;
  return Math.min(fitByWidth, fitByHeight);
}

/**
 * Produces CSS `transform` applying flip first and clockwise rotation second
 * (CSS applies transforms right-to-left), matching Canvas baked rendering and ffmpeg `-vf`.
 */
export function buildPreviewTransformCss(
  transform: PreviewTransform,
  videoWidth: number,
  videoHeight: number,
  containerAspect = 16 / 9,
): PreviewTransformCssResult {
  const quarter = isQuarterTurn(transform.rotate);
  const scaleToFit = quarter ? computeQuarterTurnFitScale(videoWidth, videoHeight, containerAspect) : 1;

  const parts: string[] = [];
  if (quarter && Math.abs(scaleToFit - 1) > 0.0001) {
    parts.push(`scale(${Number(scaleToFit.toFixed(4))})`);
  }
  if (transform.rotate !== 0) {
    parts.push(`rotate(${transform.rotate}deg)`);
  }
  if (transform.flipH) {
    parts.push("scaleX(-1)");
  }
  if (transform.flipV) {
    parts.push("scaleY(-1)");
  }

  return {
    transform: parts.length > 0 ? parts.join(" ") : "none",
    scaleToFit,
    isQuarterTurn: quarter,
  };
}

/**
 * Produces an ffmpeg `-vf` filter graph applying flip first and clockwise rotation second.
 * Returns null for the identity transform.
 */
export function buildFfmpegFilter(transform: PreviewTransform): string | null {
  if (isIdentityTransform(transform)) return null;

  const steps: string[] = [];
  if (transform.flipH) steps.push("hflip");
  if (transform.flipV) steps.push("vflip");

  switch (transform.rotate) {
    case 90:
      steps.push("transpose=1");
      break;
    case 180:
      steps.push("transpose=1,transpose=1");
      break;
    case 270:
      steps.push("transpose=2");
      break;
    case 0:
      break;
  }

  return steps.length > 0 ? steps.join(",") : null;
}

export function buildFfmpegCommandHint(filename: string, transform: PreviewTransform): string | null {
  const filter = buildFfmpegFilter(transform);
  if (!filter) return null;

  const dotIndex = filename.lastIndexOf(".");
  const outName = dotIndex > 0 ? `${filename.slice(0, dotIndex)}_transformed${filename.slice(dotIndex)}` : `${filename}_transformed`;
  return `ffmpeg -i "${filename}" -vf "${filter}" -c:a copy "${outName}"`;
}
