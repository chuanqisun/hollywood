import type { RotationDegrees, VideoTransform } from "./types";

export const IDENTITY_TRANSFORM: VideoTransform = {
  flipH: false,
  flipV: false,
  rotation: 0,
};

export function isIdentityTransform(transform: VideoTransform): boolean {
  return !transform.flipH && !transform.flipV && transform.rotation === 0;
}

export function toggleFlipH(transform: VideoTransform): VideoTransform {
  return { ...transform, flipH: !transform.flipH };
}

export function toggleFlipV(transform: VideoTransform): VideoTransform {
  return { ...transform, flipV: !transform.flipV };
}

export function rotateTransform(transform: VideoTransform, delta: 90 | -90): VideoTransform {
  const next = (((transform.rotation + delta) % 360) + 360) % 360;
  return { ...transform, rotation: next as RotationDegrees };
}

export function getTransformedDimensions(width: number, height: number, rotation: RotationDegrees): { readonly width: number; readonly height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (rotation === 90 || rotation === 270) {
    return { width: h, height: w };
  }
  return { width: w, height: h };
}

/**
 * Generates CSS transform matching the exact pixel order applied in canvas/ffmpeg:
 * First flip in source coordinates (scaleX / scaleY), then rotate clockwise.
 * In CSS right-to-left composition: `rotate(Rdeg) scale(sx, sy)`.
 */
export function buildCssTransform(transform: VideoTransform, fitScale = 1): string {
  const sx = transform.flipH ? -1 : 1;
  const sy = transform.flipV ? -1 : 1;
  if (transform.rotation === 0 && sx === 1 && sy === 1 && fitScale === 1) {
    return "none";
  }
  const parts: string[] = [];
  if (fitScale !== 1) {
    parts.push(`scale(${Number(fitScale.toFixed(4))})`);
  }
  if (transform.rotation !== 0) {
    parts.push(`rotate(${transform.rotation}deg)`);
  }
  if (sx !== 1 || sy !== 1) {
    parts.push(`scale(${sx}, ${sy})`);
  }
  return parts.join(" ");
}

/**
 * Computes fit scale so a 90°/270° rotated frame fits cleanly inside its container box.
 */
export function computePreviewFitScale(
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
  rotation: RotationDegrees,
): number {
  if (rotation === 0 || rotation === 180) return 1;
  if (containerWidth <= 0 || containerHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) return 1;

  // Displayed unrotated element size inside object-fit: contain box
  const boxAspect = containerWidth / containerHeight;
  const videoAspect = videoWidth / videoHeight;
  const renderedW = videoAspect > boxAspect ? containerWidth : containerHeight * videoAspect;
  const renderedH = videoAspect > boxAspect ? containerWidth / videoAspect : containerHeight;

  // After 90°/270° rotation, width becomes renderedH and height becomes renderedW
  const scaleX = containerWidth / renderedH;
  const scaleY = containerHeight / renderedW;
  return Math.min(1, scaleX, scaleY);
}

/**
 * Produces an exact ffmpeg `-vf` filter string equivalent to flipping in source
 * space (hflip/vflip) followed by clockwise rotation (`rotation` degrees).
 */
export function buildFfmpegFilter(transform: VideoTransform): string | null {
  const filters: string[] = [];
  if (transform.flipH) filters.push("hflip");
  if (transform.flipV) filters.push("vflip");
  if (transform.rotation === 90) filters.push("transpose=1");
  else if (transform.rotation === 180) filters.push("hflip", "vflip");
  else if (transform.rotation === 270) filters.push("transpose=2");

  // Simplify canceling pairs (e.g. hflip + hflip -> removed)
  const simplified: string[] = [];
  for (const f of filters) {
    if (f === "hflip" || f === "vflip") {
      const idx = simplified.lastIndexOf(f);
      if (idx !== -1 && simplified.slice(idx + 1).every((x) => x === "hflip" || x === "vflip")) {
        simplified.splice(idx, 1);
        continue;
      }
    }
    simplified.push(f);
  }

  return simplified.length > 0 ? simplified.join(",") : null;
}

export function formatTransformSummary(transform: VideoTransform): string {
  const parts: string[] = [];
  if (transform.flipH) parts.push("H");
  if (transform.flipV) parts.push("V");
  if (transform.rotation !== 0) parts.push(`${transform.rotation}°`);
  return parts.length > 0 ? parts.join(" ") : "0°";
}
