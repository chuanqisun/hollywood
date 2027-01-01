import { sanitizePhotoSettings } from "../core/camera-constraints";
import { buildPhotoFilename } from "../core/manifest";
import { getTransformedDimensions, isIdentityTransform } from "../core/transform";
import type { CameraSourceState, CapturedPhoto, PhotoCaptureEngine, PhotoFormat, VideoTransform } from "../core/types";

interface ImageCaptureLike {
  takePhoto(photoSettings?: Record<string, unknown>): Promise<Blob>;
  grabFrame(): Promise<ImageBitmap>;
}

export interface BakedCanvasHandle {
  readonly stream: MediaStream;
  stop(): void;
}

export function createBakedCanvasStream(sourceStream: MediaStream, getTransform: () => VideoTransform, targetFps = 30): BakedCanvasHandle {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = sourceStream;

  const trackSettings = sourceStream.getVideoTracks()[0]?.getSettings?.();
  const initialW = trackSettings?.width || 1280;
  const initialH = trackSettings?.height || 720;
  const initDims = getTransformedDimensions(initialW, initialH, getTransform().rotation);

  const canvas = document.createElement("canvas");
  canvas.width = initDims.width;
  canvas.height = initDims.height;
  const ctx = canvas.getContext("2d");

  let stopped = false;
  let rafId = 0;
  let rvfcId = 0;

  const draw = (): void => {
    if (stopped || !ctx) return;
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      const transform = getTransform();
      const dims = getTransformedDimensions(video.videoWidth, video.videoHeight, transform.rotation);
      if (canvas.width !== dims.width || canvas.height !== dims.height) {
        canvas.width = dims.width;
        canvas.height = dims.height;
      }
      drawTransformedImage(ctx, video, video.videoWidth, video.videoHeight, transform);
    }
  };

  const hasRvfc = typeof video.requestVideoFrameCallback === "function";

  const scheduleNext = (): void => {
    if (stopped) return;
    if (hasRvfc) {
      rvfcId = video.requestVideoFrameCallback(() => {
        draw();
        scheduleNext();
      });
    } else {
      rafId = requestAnimationFrame(() => {
        draw();
        scheduleNext();
      });
    }
  };

  void video.play().catch(() => {});
  scheduleNext();

  const captured = canvas.captureStream(Math.max(15, Math.min(60, targetFps || 30)));

  return {
    stream: captured,
    stop() {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (rvfcId && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(rvfcId);
      }
      for (const track of captured.getTracks()) track.stop();
      video.pause();
      video.srcObject = null;
    },
  };
}

export async function captureStillFromCamera(stream: MediaStream, state: CameraSourceState, videoEl: HTMLVideoElement | null): Promise<CapturedPhoto> {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    throw new Error("Camera has no active video track.");
  }

  const engine = state.photoEngine;
  const format = state.photoFormat;
  const quality = state.photoQuality;
  const applyTransform = state.photoApplyTransform;
  const transform = state.transform;

  const icCtor = (globalThis as unknown as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  const ic = typeof icCtor === "function" ? new icCtor(videoTrack) : null;

  const tryTakePhoto = async (): Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "takePhoto" }> => {
    if (!ic || typeof ic.takePhoto !== "function") throw new Error("ImageCapture.takePhoto unavailable");
    const sanitized = sanitizePhotoSettings(state.photoSettings, state.photoCapabilities);
    const rawBlob = Object.keys(sanitized).length > 0 ? await ic.takePhoto(sanitized) : await ic.takePhoto();

    const needsReencode = (applyTransform && !isIdentityTransform(transform)) || (rawBlob.type && rawBlob.type !== format);
    if (!needsReencode) {
      const dims = await measureBlobDimensions(rawBlob, state.width, state.height);
      return { blob: rawBlob, width: dims.width, height: dims.height, mimeType: rawBlob.type || format, engineUsed: "takePhoto" };
    }

    const bitmap = await createImageBitmap(rawBlob);
    try {
      const encoded = await encodeSourceToBlob(bitmap, bitmap.width, bitmap.height, applyTransform ? transform : null, format, quality);
      return { ...encoded, engineUsed: "takePhoto" };
    } finally {
      bitmap.close();
    }
  };

  const tryGrabFrame = async (): Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "grabFrame" }> => {
    if (!ic || typeof ic.grabFrame !== "function") throw new Error("ImageCapture.grabFrame unavailable");
    const bitmap = await ic.grabFrame();
    try {
      const encoded = await encodeSourceToBlob(bitmap, bitmap.width, bitmap.height, applyTransform ? transform : null, format, quality);
      return { ...encoded, engineUsed: "grabFrame" };
    } finally {
      bitmap.close();
    }
  };

  const tryCanvas = async (): Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "canvas" }> => {
    const sourceEl = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : await createDetachedVideoFrame(stream);
    const shouldCleanup = sourceEl !== videoEl;
    try {
      const encoded = await encodeSourceToBlob(
        sourceEl,
        sourceEl.videoWidth || state.width || 1280,
        sourceEl.videoHeight || state.height || 720,
        applyTransform ? transform : null,
        format,
        quality,
      );
      return { ...encoded, engineUsed: "canvas" };
    } finally {
      if (shouldCleanup) {
        sourceEl.pause();
        sourceEl.srcObject = null;
      }
    }
  };

  const captured = await executePhotoPipeline(engine, tryTakePhoto, tryGrabFrame, tryCanvas);
  const now = new Date();
  const filename = buildPhotoFilename(state.label, captured.mimeType as PhotoFormat, now);

  return {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceId: state.id,
    sourceLabel: state.label,
    filename,
    mimeType: captured.mimeType,
    width: captured.width,
    height: captured.height,
    sizeBytes: captured.blob.size,
    engineUsed: captured.engineUsed,
    transform,
    transformApplied: applyTransform,
    capturedAtIso: now.toISOString(),
    objectUrl: URL.createObjectURL(captured.blob),
    blob: captured.blob,
    settingsSnapshot: state.rawSettings,
  };
}

export async function captureStillFromVideoElement(
  sourceId: string,
  sourceLabel: string,
  stream: MediaStream,
  transform: VideoTransform,
  videoEl: HTMLVideoElement | null,
): Promise<CapturedPhoto> {
  const el = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : await createDetachedVideoFrame(stream);
  const shouldCleanup = el !== videoEl;
  try {
    const encoded = await encodeSourceToBlob(el, el.videoWidth || 1280, el.videoHeight || 720, transform, "image/png", 0.92);
    const now = new Date();
    return {
      id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sourceId,
      sourceLabel,
      filename: buildPhotoFilename(sourceLabel, "image/png", now),
      mimeType: encoded.mimeType,
      width: encoded.width,
      height: encoded.height,
      sizeBytes: encoded.blob.size,
      engineUsed: "canvas",
      transform,
      transformApplied: !isIdentityTransform(transform),
      capturedAtIso: now.toISOString(),
      objectUrl: URL.createObjectURL(encoded.blob),
      blob: encoded.blob,
      settingsSnapshot: null,
    };
  } finally {
    if (shouldCleanup) {
      el.pause();
      el.srcObject = null;
    }
  }
}

async function executePhotoPipeline(
  engine: PhotoCaptureEngine,
  tryTakePhoto: () => Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "takePhoto" }>,
  tryGrabFrame: () => Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "grabFrame" }>,
  tryCanvas: () => Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "canvas" }>,
): Promise<{ blob: Blob; width: number; height: number; mimeType: string; engineUsed: "takePhoto" | "grabFrame" | "canvas" }> {
  if (engine === "takePhoto") return tryTakePhoto();
  if (engine === "grabFrame") return tryGrabFrame();
  if (engine === "canvas") return tryCanvas();

  try {
    return await tryTakePhoto();
  } catch {
    try {
      return await tryGrabFrame();
    } catch {
      return tryCanvas();
    }
  }
}

function drawTransformedImage(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  transform: VideoTransform | null,
): void {
  const t = transform ?? { flipH: false, flipV: false, rotation: 0 as const };
  const dims = getTransformedDimensions(srcWidth, srcHeight, t.rotation);
  ctx.save();
  ctx.clearRect(0, 0, dims.width, dims.height);
  ctx.translate(dims.width / 2, dims.height / 2);
  if (t.rotation !== 0) {
    ctx.rotate((t.rotation * Math.PI) / 180);
  }
  ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
  ctx.drawImage(source, -srcWidth / 2, -srcHeight / 2, srcWidth, srcHeight);
  ctx.restore();
}

async function encodeSourceToBlob(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  transform: VideoTransform | null,
  format: PhotoFormat,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number; mimeType: string }> {
  const dims = getTransformedDimensions(srcWidth, srcHeight, transform?.rotation ?? 0);
  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable.");
  drawTransformedImage(ctx, source, srcWidth, srcHeight, transform);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas image encoding failed."))), format, format === "image/png" ? undefined : quality);
  });

  return { blob, width: dims.width, height: dims.height, mimeType: blob.type || format };
}

async function measureBlobDimensions(blob: Blob, fallbackW: number, fallbackH: number): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap !== "function") {
    return { width: fallbackW, height: fallbackH };
  }
  try {
    const bm = await createImageBitmap(blob);
    const result = { width: bm.width, height: bm.height };
    bm.close();
    return result;
  } catch {
    return { width: fallbackW, height: fallbackH };
  }
}

async function createDetachedVideoFrame(stream: MediaStream): Promise<HTMLVideoElement> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out reading video frame.")), 3000);
    video.onloadeddata = () => {
      clearTimeout(timeout);
      resolve();
    };
    void video.play().catch(() => {});
  });
  return video;
}
