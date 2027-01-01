import type { PhotoCaptureEngine, PhotoFormat, VideoTransform } from "../../../shared/media-types";
import type { CapturedPhoto } from "../../outputs/output-feed";
import type { StagedPhotoPayload } from "../../outputs/outputs-controller";
import { buildPhotoFilename } from "../../recording/manifest";
import { resolveAutoPhotoEngineOrder, sanitizePhotoSettings } from "../camera/camera-constraints";
import type { CameraSourceState } from "../types";
import { getTransformedDimensions, isIdentityTransform } from "./transform";

const DEFAULT_PHOTO_QUALITY = 0.92;
const IDENTITY_TX: VideoTransform = { flipH: false, flipV: false, rotation: 0 };

interface ImageCaptureLike {
  takePhoto(photoSettings?: Record<string, unknown>): Promise<Blob>;
  grabFrame(): Promise<ImageBitmap>;
}

export interface BakedCanvasHandle {
  readonly stream: MediaStream;
  stop(): void;
}

interface EncodeJobResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
}

interface FrameStageResult {
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly thumbnailDataUrl: string | null;
  readonly finalizeBlob: Promise<EncodeJobResult>;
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
    const blob = await canvas.convertToBlob({ type: format, quality: format === "image/png" ? undefined : quality });
    self.postMessage({ id, blob, width: outW, height: outH, mimeType: blob.type || format });
  } catch (err) {
    try { if (bitmap && bitmap.close) bitmap.close(); } catch {}
    self.postMessage({ id, error: err && err.message ? err.message : String(err) });
  }
};
`;

let encodeWorker: Worker | null = null;
let nextEncodeJobId = 1;
const pendingEncodeJobs = new Map<number, { resolve: (res: EncodeJobResult) => void; reject: (err: Error) => void }>();

export function createBakedCanvasStream(sourceStream: MediaStream, getTransform: () => VideoTransform, targetFps = 30): BakedCanvasHandle {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = sourceStream;

  const trackSettings = sourceStream.getVideoTracks()[0]?.getSettings?.();
  const initDims = getTransformedDimensions(trackSettings?.width || 1280, trackSettings?.height || 720, getTransform().rotation);

  const canvas = document.createElement("canvas");
  canvas.width = initDims.width;
  canvas.height = initDims.height;
  const ctx = canvas.getContext("2d");

  let stopped = false;
  let rafId = 0;
  let rvfcId = 0;

  const draw = (): void => {
    if (stopped || !ctx || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    const transform = getTransform();
    const dims = getTransformedDimensions(video.videoWidth, video.videoHeight, transform.rotation);
    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }
    drawOriented(ctx, video, video.videoWidth, video.videoHeight, dims.width, dims.height, transform);
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    if (typeof video.requestVideoFrameCallback === "function") {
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
      if (rvfcId && typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(rvfcId);
      for (const track of captured.getTracks()) track.stop();
      video.pause();
      video.srcObject = null;
    },
  };
}

export async function captureStillFromCamera(stream: MediaStream, state: CameraSourceState, videoEl: HTMLVideoElement | null): Promise<StagedPhotoPayload> {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) throw new Error("Camera has no active video track.");

  const format = state.photoFormat;
  const activeTransform = state.photoApplyTransform ? state.transform : null;
  const icCtor = (globalThis as unknown as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  const ic = typeof icCtor === "function" ? new icCtor(videoTrack) : null;

  const stageBitmap = (bitmap: ImageBitmap, rawBlob?: Blob): FrameStageResult => {
    const outDims = getTransformedDimensions(bitmap.width, bitmap.height, activeTransform?.rotation ?? 0);
    const thumbnailDataUrl = drawThumbnailDataUrl(bitmap, bitmap.width, bitmap.height, activeTransform);
    if (rawBlob) {
      const { width, height } = bitmap;
      bitmap.close();
      const mimeType = rawBlob.type || format;
      return { width, height, mimeType, thumbnailDataUrl, finalizeBlob: Promise.resolve({ blob: rawBlob, width, height, mimeType }) };
    }
    return {
      width: outDims.width,
      height: outDims.height,
      mimeType: format,
      thumbnailDataUrl,
      finalizeBlob: encodeBitmapInBackground(bitmap, activeTransform, format, DEFAULT_PHOTO_QUALITY),
    };
  };

  const runners: Record<Exclude<PhotoCaptureEngine, "auto">, () => Promise<FrameStageResult>> = {
    async grabFrame() {
      if (!ic?.grabFrame) throw new Error("ImageCapture.grabFrame unavailable");
      return stageBitmap(await ic.grabFrame());
    },
    canvas: () => stageVideoElementFrame(stream, videoEl, state.width || 1280, state.height || 720, activeTransform, format),
    async takePhoto() {
      if (!ic?.takePhoto) throw new Error("ImageCapture.takePhoto unavailable");
      const sanitized = sanitizePhotoSettings(state.photoSettings, state.photoCapabilities);
      const rawBlob = Object.keys(sanitized).length > 0 ? await ic.takePhoto(sanitized) : await ic.takePhoto();
      const needsReencode = (state.photoApplyTransform && !isIdentityTransform(state.transform)) || (rawBlob.type && rawBlob.type !== format);
      if (typeof createImageBitmap === "function") {
        return stageBitmap(await createImageBitmap(rawBlob), needsReencode ? undefined : rawBlob);
      }
      const mimeType = rawBlob.type || format;
      return {
        width: state.width,
        height: state.height,
        mimeType,
        thumbnailDataUrl: null,
        finalizeBlob: Promise.resolve({ blob: rawBlob, width: state.width, height: state.height, mimeType }),
      };
    },
  };

  const order = state.photoEngine === "auto" ? resolveAutoPhotoEngineOrder(state.photoSettings) : [state.photoEngine];
  let lastErr: unknown;
  for (const step of order) {
    try {
      return buildStagedPhotoPayload(state.id, state.label, state.transform, await runners[step]());
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All still photo engines failed.");
}

export async function captureStillFromVideoElement(
  sourceId: string,
  sourceLabel: string,
  stream: MediaStream,
  transform: VideoTransform,
  videoEl: HTMLVideoElement | null,
  format: PhotoFormat = "image/png",
): Promise<StagedPhotoPayload> {
  return buildStagedPhotoPayload(sourceId, sourceLabel, transform, await stageVideoElementFrame(stream, videoEl, 1280, 720, transform, format));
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
      // Fallback below
    }
  }

  try {
    const video = await createDetachedVideoFrame(stream);
    try {
      return video.videoWidth > 0 && video.videoHeight > 0 ? drawThumbnailDataUrl(video, video.videoWidth, video.videoHeight, transform) : null;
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
    await waitForVideoData(video);
    return video.videoWidth > 0 && video.videoHeight > 0 ? drawThumbnailDataUrl(video, video.videoWidth, video.videoHeight, transform) : null;
  } catch {
    return null;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function stageVideoElementFrame(
  stream: MediaStream,
  videoEl: HTMLVideoElement | null,
  fallbackW: number,
  fallbackH: number,
  transform: VideoTransform | null,
  format: PhotoFormat,
): Promise<FrameStageResult> {
  const sourceEl = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : await createDetachedVideoFrame(stream);
  const release = () => {
    if (sourceEl !== videoEl) {
      sourceEl.pause();
      sourceEl.srcObject = null;
    }
  };

  const srcW = sourceEl.videoWidth || fallbackW;
  const srcH = sourceEl.videoHeight || fallbackH;
  const outDims = getTransformedDimensions(srcW, srcH, transform?.rotation ?? 0);
  const thumbnailDataUrl = drawThumbnailDataUrl(sourceEl, srcW, srcH, transform);

  let finalizeBlob: Promise<EncodeJobResult>;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(sourceEl);
      release();
      finalizeBlob = encodeBitmapInBackground(bitmap, transform, format, DEFAULT_PHOTO_QUALITY);
    } catch {
      finalizeBlob = encodeSourceToBlob(sourceEl, srcW, srcH, transform, format, DEFAULT_PHOTO_QUALITY).finally(release);
    }
  } else {
    finalizeBlob = encodeSourceToBlob(sourceEl, srcW, srcH, transform, format, DEFAULT_PHOTO_QUALITY).finally(release);
  }

  return { width: outDims.width, height: outDims.height, mimeType: format, thumbnailDataUrl, finalizeBlob };
}

function buildStagedPhotoPayload(sourceId: string, sourceLabel: string, transform: VideoTransform, staged: FrameStageResult): StagedPhotoPayload {
  const now = new Date();
  const initialPhoto: CapturedPhoto = {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceId,
    sourceLabel,
    filename: buildPhotoFilename(sourceLabel, staged.mimeType as PhotoFormat, now),
    mimeType: staged.mimeType,
    width: staged.width,
    height: staged.height,
    sizeBytes: 0,
    transform,
    capturedAtIso: now.toISOString(),
    opfsPath: null,
    thumbnailDataUrl: staged.thumbnailDataUrl,
  };
  return { initialPhoto, finalizeBlob: staged.finalizeBlob };
}

function getEncodeWorker(): Worker | null {
  if (typeof Worker !== "function" || typeof OffscreenCanvas !== "function") return null;
  if (encodeWorker) return encodeWorker;
  try {
    const worker = new Worker(URL.createObjectURL(new Blob([IMAGE_ENCODE_WORKER_SOURCE], { type: "application/javascript" })));
    worker.onmessage = (event: MessageEvent<{ id: number; blob?: Blob; width?: number; height?: number; mimeType?: string; error?: string }>) => {
      const job = pendingEncodeJobs.get(event.data.id);
      if (!job) return;
      pendingEncodeJobs.delete(event.data.id);
      if (event.data.error || !event.data.blob) job.reject(new Error(event.data.error || "Background image encoding failed."));
      else job.resolve({ blob: event.data.blob, width: event.data.width ?? 0, height: event.data.height ?? 0, mimeType: event.data.mimeType || "image/png" });
    };
    worker.onerror = () => {
      for (const job of pendingEncodeJobs.values()) job.reject(new Error("Image encode worker crashed."));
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
  const t = transform ?? IDENTITY_TX;
  const worker = getEncodeWorker();
  if (worker) {
    const id = nextEncodeJobId++;
    return new Promise<EncodeJobResult>((resolve, reject) => {
      pendingEncodeJobs.set(id, { resolve, reject });
      worker.postMessage({ id, bitmap, width: bitmap.width, height: bitmap.height, flipH: t.flipH, flipV: t.flipV, rotation: t.rotation, format, quality }, [
        bitmap,
      ]);
    });
  }
  return encodeSourceToBlob(bitmap, bitmap.width, bitmap.height, transform, format, quality).finally(() => bitmap.close());
}

function drawOriented(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  drawW: number,
  drawH: number,
  outW: number,
  outH: number,
  transform: VideoTransform | null,
): void {
  const t = transform ?? IDENTITY_TX;
  ctx.save();
  ctx.clearRect(0, 0, outW, outH);
  ctx.translate(outW / 2, outH / 2);
  if (t.rotation !== 0) ctx.rotate((t.rotation * Math.PI) / 180);
  ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawThumbnailDataUrl(source: CanvasImageSource, srcW: number, srcH: number, transform: VideoTransform | null): string | null {
  const oriented = getTransformedDimensions(srcW, srcH, transform?.rotation ?? 0);
  const scale = Math.min(1, 192 / Math.max(1, oriented.width), 108 / Math.max(1, oriented.height));
  const outW = Math.max(16, Math.round(oriented.width * scale));
  const outH = Math.max(16, Math.round(oriented.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  drawOriented(ctx, source, Math.max(1, Math.round(srcW * scale)), Math.max(1, Math.round(srcH * scale)), outW, outH, transform);
  try {
    return canvas.toDataURL("image/jpeg", 0.78);
  } catch {
    return null;
  }
}

async function encodeSourceToBlob(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  transform: VideoTransform | null,
  format: PhotoFormat,
  quality: number,
): Promise<EncodeJobResult> {
  const dims = getTransformedDimensions(srcW, srcH, transform?.rotation ?? 0);
  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable.");
  drawOriented(ctx, source, srcW, srcH, dims.width, dims.height, transform);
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
  void video.play().catch(() => {});
  await waitForVideoData(video);
  return video;
}

function waitForVideoData(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out reading video frame.")), 3000);
    video.onloadeddata = () => {
      clearTimeout(timeout);
      resolve();
    };
    video.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Video frame error."));
    };
  });
}
