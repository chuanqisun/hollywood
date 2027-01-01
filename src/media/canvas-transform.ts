import { resolveAutoPhotoEngineOrder, sanitizePhotoSettings } from "../core/camera-constraints";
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

export interface StagedPhotoCapture {
  readonly initialPhoto: CapturedPhoto;
  readonly finalizeBlob: Promise<{ readonly blob: Blob; readonly width: number; readonly height: number; readonly mimeType: string }>;
}

const IMAGE_ENCODE_WORKER_SOURCE = `
self.onmessage = async (event) => {
  const { id, bitmap, width, height, flipH, flipV, rotation, format, quality } = event.data;
  try {
    const isQuarter = rotation === 90 || rotation === 270;
    const outW = isQuarter ? height : width;
    const outH = isQuarter ? width : height;
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
    ctx.translate(outW / 2, outH / 2);
    if (rotation) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    ctx.drawImage(bitmap, -width / 2, -height / 2, width, height);
    bitmap.close();
    const blob = await canvas.convertToBlob({
      type: format,
      quality: format === "image/png" ? undefined : quality,
    });
    self.postMessage({ id, blob, width: outW, height: outH, mimeType: blob.type || format });
  } catch (err) {
    try { if (bitmap && bitmap.close) bitmap.close(); } catch {}
    self.postMessage({ id, error: err && err.message ? err.message : String(err) });
  }
};
`;

interface EncodeJobResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
}

let encodeWorker: Worker | null = null;
let encodeWorkerUrl: string | null = null;
let nextEncodeJobId = 1;
const pendingEncodeJobs = new Map<number, { resolve: (res: EncodeJobResult) => void; reject: (err: Error) => void }>();

function getEncodeWorker(): Worker | null {
  if (typeof Worker !== "function" || typeof OffscreenCanvas !== "function") return null;
  if (encodeWorker) return encodeWorker;
  try {
    encodeWorkerUrl = URL.createObjectURL(new Blob([IMAGE_ENCODE_WORKER_SOURCE], { type: "application/javascript" }));
    const worker = new Worker(encodeWorkerUrl);
    worker.onmessage = (event: MessageEvent<{ id: number; blob?: Blob; width?: number; height?: number; mimeType?: string; error?: string }>) => {
      const job = pendingEncodeJobs.get(event.data.id);
      if (!job) return;
      pendingEncodeJobs.delete(event.data.id);
      if (event.data.error || !event.data.blob) {
        job.reject(new Error(event.data.error || "Background image encoding failed."));
      } else {
        job.resolve({
          blob: event.data.blob,
          width: event.data.width ?? 0,
          height: event.data.height ?? 0,
          mimeType: event.data.mimeType || "image/png",
        });
      }
    };
    worker.onerror = () => {
      for (const [, job] of pendingEncodeJobs) {
        job.reject(new Error("Image encode worker crashed."));
      }
      pendingEncodeJobs.clear();
      encodeWorker = null;
    };
    encodeWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

function encodeBitmapInBackground(bitmap: ImageBitmap, transform: VideoTransform | null, format: PhotoFormat, quality: number): Promise<EncodeJobResult> {
  const t = transform ?? { flipH: false, flipV: false, rotation: 0 as const };
  const worker = getEncodeWorker();
  if (worker) {
    const id = nextEncodeJobId;
    nextEncodeJobId += 1;
    return new Promise<EncodeJobResult>((resolve, reject) => {
      pendingEncodeJobs.set(id, { resolve, reject });
      worker.postMessage(
        {
          id,
          bitmap,
          width: bitmap.width,
          height: bitmap.height,
          flipH: t.flipH,
          flipV: t.flipV,
          rotation: t.rotation,
          format,
          quality,
        },
        [bitmap],
      );
    });
  }

  return encodeSourceToBlob(bitmap, bitmap.width, bitmap.height, transform, format, quality).finally(() => {
    bitmap.close();
  });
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

interface FrameStageResult {
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly engineUsed: "takePhoto" | "grabFrame" | "canvas";
  readonly thumbnailDataUrl: string | null;
  readonly finalizeBlob: Promise<EncodeJobResult>;
}

export async function captureStillFromCamera(stream: MediaStream, state: CameraSourceState, videoEl: HTMLVideoElement | null): Promise<StagedPhotoCapture> {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    throw new Error("Camera has no active video track.");
  }

  const engine = state.photoEngine;
  const format = state.photoFormat;
  const quality = state.photoQuality;
  const applyTransform = state.photoApplyTransform;
  const activeTransform = applyTransform ? state.transform : null;

  const icCtor = (globalThis as unknown as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  const ic = typeof icCtor === "function" ? new icCtor(videoTrack) : null;

  const tryGrabFrame = async (): Promise<FrameStageResult> => {
    if (!ic || typeof ic.grabFrame !== "function") throw new Error("ImageCapture.grabFrame unavailable");
    const bitmap = await ic.grabFrame();
    const outDims = getTransformedDimensions(bitmap.width, bitmap.height, activeTransform?.rotation ?? 0);
    // Draw tiny thumbnail directly from already-captured bitmap (~1 ms), then transfer bitmap zero-copy to worker
    const thumbnailDataUrl = drawThumbnailDataUrl(bitmap, bitmap.width, bitmap.height, activeTransform);
    const finalizeBlob = encodeBitmapInBackground(bitmap, activeTransform, format, quality);
    return {
      width: outDims.width,
      height: outDims.height,
      mimeType: format,
      engineUsed: "grabFrame",
      thumbnailDataUrl,
      finalizeBlob,
    };
  };

  const tryCanvas = async (): Promise<FrameStageResult> => {
    const sourceEl = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : await createDetachedVideoFrame(stream);
    const shouldCleanup = sourceEl !== videoEl;
    const srcW = sourceEl.videoWidth || state.width || 1280;
    const srcH = sourceEl.videoHeight || state.height || 720;
    const outDims = getTransformedDimensions(srcW, srcH, activeTransform?.rotation ?? 0);
    const thumbnailDataUrl = drawThumbnailDataUrl(sourceEl, srcW, srcH, activeTransform);

    let finalizeBlob: Promise<EncodeJobResult>;
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(sourceEl);
        if (shouldCleanup) {
          sourceEl.pause();
          sourceEl.srcObject = null;
        }
        finalizeBlob = encodeBitmapInBackground(bitmap, activeTransform, format, quality);
      } catch {
        finalizeBlob = encodeSourceToBlob(sourceEl, srcW, srcH, activeTransform, format, quality).finally(() => {
          if (shouldCleanup) {
            sourceEl.pause();
            sourceEl.srcObject = null;
          }
        });
      }
    } else {
      finalizeBlob = encodeSourceToBlob(sourceEl, srcW, srcH, activeTransform, format, quality).finally(() => {
        if (shouldCleanup) {
          sourceEl.pause();
          sourceEl.srcObject = null;
        }
      });
    }

    return {
      width: outDims.width,
      height: outDims.height,
      mimeType: format,
      engineUsed: "canvas",
      thumbnailDataUrl,
      finalizeBlob,
    };
  };

  const tryTakePhoto = async (): Promise<FrameStageResult> => {
    if (!ic || typeof ic.takePhoto !== "function") throw new Error("ImageCapture.takePhoto unavailable");
    const sanitized = sanitizePhotoSettings(state.photoSettings, state.photoCapabilities);
    const rawBlob = Object.keys(sanitized).length > 0 ? await ic.takePhoto(sanitized) : await ic.takePhoto();
    const needsReencode = (applyTransform && !isIdentityTransform(state.transform)) || (rawBlob.type && rawBlob.type !== format);

    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(rawBlob);
      const outDims = getTransformedDimensions(bitmap.width, bitmap.height, activeTransform?.rotation ?? 0);
      const thumbnailDataUrl = drawThumbnailDataUrl(bitmap, bitmap.width, bitmap.height, activeTransform);
      if (!needsReencode) {
        const width = bitmap.width;
        const height = bitmap.height;
        bitmap.close();
        const mimeType = rawBlob.type || format;
        return {
          width,
          height,
          mimeType,
          engineUsed: "takePhoto",
          thumbnailDataUrl,
          finalizeBlob: Promise.resolve({ blob: rawBlob, width, height, mimeType }),
        };
      }
      const finalizeBlob = encodeBitmapInBackground(bitmap, activeTransform, format, quality);
      return {
        width: outDims.width,
        height: outDims.height,
        mimeType: format,
        engineUsed: "takePhoto",
        thumbnailDataUrl,
        finalizeBlob,
      };
    }

    const mimeType = rawBlob.type || format;
    return {
      width: state.width,
      height: state.height,
      mimeType,
      engineUsed: "takePhoto",
      thumbnailDataUrl: null,
      finalizeBlob: Promise.resolve({ blob: rawBlob, width: state.width, height: state.height, mimeType }),
    };
  };

  const staged = await executePhotoPipeline(engine, state.photoSettings, {
    takePhoto: tryTakePhoto,
    grabFrame: tryGrabFrame,
    canvas: tryCanvas,
  });

  const now = new Date();
  const filename = buildPhotoFilename(state.label, staged.mimeType as PhotoFormat, now);

  const initialPhoto: CapturedPhoto = {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceId: state.id,
    sourceLabel: state.label,
    filename,
    mimeType: staged.mimeType,
    width: staged.width,
    height: staged.height,
    sizeBytes: 0,
    engineUsed: staged.engineUsed,
    transform: state.transform,
    transformApplied: applyTransform,
    capturedAtIso: now.toISOString(),
    opfsPath: null,
    thumbnailDataUrl: staged.thumbnailDataUrl,
    objectUrl: null,
    blob: null,
    settingsSnapshot: state.rawSettings,
  };

  return { initialPhoto, finalizeBlob: staged.finalizeBlob };
}

export async function captureStillFromVideoElement(
  sourceId: string,
  sourceLabel: string,
  stream: MediaStream,
  transform: VideoTransform,
  videoEl: HTMLVideoElement | null,
  format: PhotoFormat = "image/png",
  quality = 0.92,
): Promise<StagedPhotoCapture> {
  const el = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : await createDetachedVideoFrame(stream);
  const shouldCleanup = el !== videoEl;
  const srcW = el.videoWidth || 1280;
  const srcH = el.videoHeight || 720;
  const outDims = getTransformedDimensions(srcW, srcH, transform.rotation);
  const thumbnailDataUrl = drawThumbnailDataUrl(el, srcW, srcH, transform);

  let finalizeBlob: Promise<EncodeJobResult>;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(el);
      if (shouldCleanup) {
        el.pause();
        el.srcObject = null;
      }
      finalizeBlob = encodeBitmapInBackground(bitmap, transform, format, quality);
    } catch {
      finalizeBlob = encodeSourceToBlob(el, srcW, srcH, transform, format, quality).finally(() => {
        if (shouldCleanup) {
          el.pause();
          el.srcObject = null;
        }
      });
    }
  } else {
    finalizeBlob = encodeSourceToBlob(el, srcW, srcH, transform, format, quality).finally(() => {
      if (shouldCleanup) {
        el.pause();
        el.srcObject = null;
      }
    });
  }

  const now = new Date();
  const initialPhoto: CapturedPhoto = {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceId,
    sourceLabel,
    filename: buildPhotoFilename(sourceLabel, format, now),
    mimeType: format,
    width: outDims.width,
    height: outDims.height,
    sizeBytes: 0,
    engineUsed: "canvas",
    transform,
    transformApplied: !isIdentityTransform(transform),
    capturedAtIso: now.toISOString(),
    opfsPath: null,
    thumbnailDataUrl,
    objectUrl: null,
    blob: null,
    settingsSnapshot: null,
  };

  return { initialPhoto, finalizeBlob };
}

export async function captureVideoStreamThumbnail(stream: MediaStream, transform: VideoTransform | null): Promise<string | null> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== "live") return null;

  const icCtor = (globalThis as unknown as { ImageCapture?: new (t: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  if (typeof icCtor === "function") {
    try {
      const ic = new icCtor(track);
      if (typeof ic.grabFrame === "function") {
        const bitmap = await ic.grabFrame();
        try {
          return drawThumbnailDataUrl(bitmap, bitmap.width, bitmap.height, transform);
        } finally {
          bitmap.close();
        }
      }
    } catch {
      // Fallback to detached video element
    }
  }

  try {
    const video = await createDetachedVideoFrame(stream);
    try {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        return drawThumbnailDataUrl(video, video.videoWidth, video.videoHeight, transform);
      }
      return null;
    } finally {
      video.pause();
      video.srcObject = null;
    }
  } catch {
    return null;
  }
}

export async function captureVideoBlobThumbnail(blob: Blob, transform: VideoTransform | null = null): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Thumbnail timeout")), 3000);
      video.onloadeddata = () => {
        clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("Thumbnail video error"));
      };
    });
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return null;
    return drawThumbnailDataUrl(video, video.videoWidth, video.videoHeight, transform);
  } catch {
    return null;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

function drawThumbnailDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  transform: VideoTransform | null,
  maxW = 192,
  maxH = 108,
): string | null {
  const t = transform ?? { flipH: false, flipV: false, rotation: 0 as const };
  const oriented = getTransformedDimensions(srcWidth, srcHeight, t.rotation);
  const scale = Math.min(1, maxW / Math.max(1, oriented.width), maxH / Math.max(1, oriented.height));
  const outW = Math.max(16, Math.round(oriented.width * scale));
  const outH = Math.max(16, Math.round(oriented.height * scale));
  const drawW = Math.max(1, Math.round(srcWidth * scale));
  const drawH = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  if (t.rotation !== 0) {
    ctx.rotate((t.rotation * Math.PI) / 180);
  }
  ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  try {
    return canvas.toDataURL("image/jpeg", 0.78);
  } catch {
    return null;
  }
}

async function executePhotoPipeline(
  engine: PhotoCaptureEngine,
  settings: CameraSourceState["photoSettings"],
  runners: {
    readonly takePhoto: () => Promise<FrameStageResult>;
    readonly grabFrame: () => Promise<FrameStageResult>;
    readonly canvas: () => Promise<FrameStageResult>;
  },
): Promise<FrameStageResult> {
  if (engine !== "auto") {
    return runners[engine]();
  }
  const order = resolveAutoPhotoEngineOrder(settings);
  let lastErr: unknown;
  for (const step of order) {
    try {
      return await runners[step]();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All still photo engines failed.");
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
): Promise<EncodeJobResult> {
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
