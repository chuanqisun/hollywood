import { buildEffectivePhotoSettings } from "./camera-capabilities";
import { buildGalleryManifest, buildPhotoFilename, extractSettingsSnapshot } from "./capture-utils";
import { DEFAULT_TRANSFORM, drawTransformedSource, getRotatedDimensions, isIdentityTransform } from "./transform";
import type {
  CameraSession,
  CaptureConfig,
  CaptureEngineMode,
  CapturedPhoto,
  FileSystemDirectoryHandleLike,
  OutputImageFormat,
  PhotoSettingsLike,
  ResolvedCaptureEngine,
  TransformState,
} from "./types";

export interface BurstContext {
  readonly index: number;
  readonly total: number;
}

export interface EngineAttemptResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly reencoded: boolean;
}

export interface FallbackExecutionResult {
  readonly actualEngine: ResolvedCaptureEngine;
  readonly fallbackReason: string | null;
  readonly result: EngineAttemptResult;
}

export interface CaptureEngineRunners {
  readonly takePhoto?: () => Promise<EngineAttemptResult>;
  readonly grabFrame?: () => Promise<EngineAttemptResult>;
  readonly canvas: () => Promise<EngineAttemptResult>;
}

export async function runCaptureWithFallback(requestedEngine: CaptureEngineMode, runners: CaptureEngineRunners): Promise<FallbackExecutionResult> {
  if (requestedEngine === "takePhoto") {
    if (!runners.takePhoto) {
      throw new Error("ImageCapture.takePhoto() is not supported by this browser or track.");
    }
    const result = await runners.takePhoto();
    return { actualEngine: "takePhoto", fallbackReason: null, result };
  }

  if (requestedEngine === "grabFrame") {
    if (!runners.grabFrame) {
      throw new Error("ImageCapture.grabFrame() is not supported by this browser or track.");
    }
    const result = await runners.grabFrame();
    return { actualEngine: "grabFrame", fallbackReason: null, result };
  }

  if (requestedEngine === "canvas") {
    const result = await runners.canvas();
    return { actualEngine: "canvas", fallbackReason: null, result };
  }

  // Auto mode: takePhoto -> grabFrame -> canvas
  const reasons: string[] = [];

  if (runners.takePhoto) {
    try {
      const result = await runners.takePhoto();
      return { actualEngine: "takePhoto", fallbackReason: null, result };
    } catch (err) {
      reasons.push(`takePhoto failed: ${toErrorMessage(err)}`);
    }
  } else {
    reasons.push("takePhoto unavailable");
  }

  if (runners.grabFrame) {
    try {
      const result = await runners.grabFrame();
      return { actualEngine: "grabFrame", fallbackReason: reasons.join("; "), result };
    } catch (err) {
      reasons.push(`grabFrame failed: ${toErrorMessage(err)}`);
    }
  } else {
    reasons.push("grabFrame unavailable");
  }

  const result = await runners.canvas();
  return { actualEngine: "canvas", fallbackReason: reasons.join("; "), result };
}

export async function capturePhotoFromSession(session: CameraSession, config: CaptureConfig, burst?: BurstContext): Promise<CapturedPhoto> {
  const initialState = session.state$.value;
  if (initialState.isEnded || session.track.readyState === "ended") {
    throw new Error(`Camera "${initialState.label}" stream has ended.`);
  }

  session.state$.next({ ...initialState, isCapturing: true, lastError: null });
  session.flash$.next(Date.now());

  try {
    const state = session.state$.value;
    const effectiveTransform = config.applyTransformToSaved ? state.transform : DEFAULT_TRANSFORM;
    const photoSettingsToPass = buildEffectivePhotoSettings(state.desiredPhotoSettings, state.photoCapabilities);

    const runners: CaptureEngineRunners = {
      takePhoto:
        session.imageCapture && typeof session.imageCapture.takePhoto === "function"
          ? () => captureViaTakePhoto(session, photoSettingsToPass, config, effectiveTransform)
          : undefined,
      grabFrame:
        session.imageCapture && typeof session.imageCapture.grabFrame === "function"
          ? () => captureViaGrabFrame(session, config, effectiveTransform)
          : undefined,
      canvas: () => captureViaVideoCanvas(session, config, effectiveTransform),
    };

    const execution = await runCaptureWithFallback(config.engine, runners);
    const capturedAt = new Date();
    const liveTrackSettings = safeReadTrackSettings(session.track) ?? state.trackSettings;
    const livePhotoSettings = (await safeReadPhotoSettings(session)) ?? state.photoSettings;

    const mimeType = normalizeMime(execution.result.blob.type) || config.format;
    const filename = buildPhotoFilename({
      cameraLabel: state.label,
      capturedAt,
      mimeType,
      burstIndex: burst?.index ?? null,
      burstTotal: burst?.total ?? null,
    });

    const objectUrl = URL.createObjectURL(execution.result.blob);

    return {
      id: createPhotoId(),
      filename,
      cameraId: session.id,
      deviceId: session.deviceId,
      cameraLabel: state.label,
      blob: execution.result.blob,
      objectUrl,
      mimeType,
      byteSize: execution.result.blob.size,
      width: execution.result.width,
      height: execution.result.height,
      sourceWidth: execution.result.sourceWidth,
      sourceHeight: execution.result.sourceHeight,
      requestedEngine: config.engine,
      actualEngine: execution.actualEngine,
      reencoded: execution.result.reencoded,
      fallbackReason: execution.fallbackReason,
      transform: { ...state.transform },
      transformAppliedToFile: config.applyTransformToSaved && !isIdentityTransform(state.transform),
      capturedAtIso: capturedAt.toISOString(),
      burstIndex: burst?.index ?? null,
      burstTotal: burst?.total ?? null,
      settingsSnapshot: extractSettingsSnapshot(liveTrackSettings, livePhotoSettings),
    };
  } catch (err) {
    const message = toErrorMessage(err);
    session.state$.next({ ...session.state$.value, lastError: `Capture error: ${message}` });
    throw err;
  } finally {
    session.state$.next({ ...session.state$.value, isCapturing: false });
  }
}

export function isDirectoryPickerSupported(): boolean {
  const g = globalThis as unknown as { showDirectoryPicker?: unknown };
  return typeof g.showDirectoryPicker === "function";
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadGalleryManifest(photos: readonly CapturedPhoto[]): void {
  const manifest = buildGalleryManifest(photos);
  const json = JSON.stringify(manifest, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  downloadBlob(blob, `camera-manifest-${stamp}.json`);
}

export async function saveGalleryToDirectory(photos: readonly CapturedPhoto[]): Promise<{ readonly directoryName: string; readonly writtenCount: number }> {
  const g = globalThis as unknown as {
    showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandleLike>;
  };
  if (typeof g.showDirectoryPicker !== "function") {
    throw new Error("window.showDirectoryPicker() is not supported in this browser.");
  }

  const dirHandle = await g.showDirectoryPicker({ mode: "readwrite" });
  const usedNames = new Set<string>();
  let writtenCount = 0;

  for (const photo of photos) {
    const uniqueName = deduplicateFilename(photo.filename, usedNames);
    usedNames.add(uniqueName);
    const fileHandle = await dirHandle.getFileHandle(uniqueName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(photo.blob);
    await writable.close();
    writtenCount += 1;
  }

  const manifest = buildGalleryManifest(photos);
  const manifestHandle = await dirHandle.getFileHandle("manifest.json", { create: true });
  const manifestWritable = await manifestHandle.createWritable();
  await manifestWritable.write(JSON.stringify(manifest, null, 2));
  await manifestWritable.close();

  return { directoryName: dirHandle.name, writtenCount };
}

async function captureViaTakePhoto(
  session: CameraSession,
  photoSettings: PhotoSettingsLike,
  config: CaptureConfig,
  effectiveTransform: TransformState,
): Promise<EngineAttemptResult> {
  const ic = session.imageCapture;
  if (!ic || typeof ic.takePhoto !== "function") {
    throw new Error("ImageCapture.takePhoto() unavailable.");
  }

  const rawBlob = Object.keys(photoSettings).length > 0 ? await ic.takePhoto(photoSettings) : await ic.takePhoto();
  const decoded = await decodeBlobToImageSource(rawBlob);

  try {
    const sourceWidth = decoded.width;
    const sourceHeight = decoded.height;
    const needsTransform = !isIdentityTransform(effectiveTransform);
    const rawMime = normalizeMime(rawBlob.type) || "image/jpeg";
    const needsFormatChange = rawMime !== config.format;
    const needsQualityReencode = config.format !== "image/png" && config.quality < 0.9;

    if (!needsTransform && !needsFormatChange && !needsQualityReencode) {
      return {
        blob: rawBlob,
        width: sourceWidth,
        height: sourceHeight,
        sourceWidth,
        sourceHeight,
        reencoded: false,
      };
    }

    const encoded = await encodeSourceThroughCanvas(decoded.source, sourceWidth, sourceHeight, effectiveTransform, config.format, config.quality);
    return {
      ...encoded,
      sourceWidth,
      sourceHeight,
      reencoded: true,
    };
  } finally {
    decoded.dispose();
  }
}

async function captureViaGrabFrame(session: CameraSession, config: CaptureConfig, effectiveTransform: TransformState): Promise<EngineAttemptResult> {
  const ic = session.imageCapture;
  if (!ic || typeof ic.grabFrame !== "function") {
    throw new Error("ImageCapture.grabFrame() unavailable.");
  }

  const bitmap = await ic.grabFrame();
  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    const encoded = await encodeSourceThroughCanvas(bitmap, sourceWidth, sourceHeight, effectiveTransform, config.format, config.quality);
    return {
      ...encoded,
      sourceWidth,
      sourceHeight,
      reencoded: true,
    };
  } finally {
    bitmap.close();
  }
}

async function captureViaVideoCanvas(session: CameraSession, config: CaptureConfig, effectiveTransform: TransformState): Promise<EngineAttemptResult> {
  const video = session.videoElRef.current;
  if (!video) {
    throw new Error("Viewfinder <video> element is not mounted.");
  }
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("Video frame is not ready yet (0×0 dimensions).");
  }

  const encoded = await encodeSourceThroughCanvas(video, sourceWidth, sourceHeight, effectiveTransform, config.format, config.quality);
  return {
    ...encoded,
    sourceWidth,
    sourceHeight,
    reencoded: true,
  };
}

async function encodeSourceThroughCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  transform: TransformState,
  format: OutputImageFormat,
  quality: number,
): Promise<{ readonly blob: Blob; readonly width: number; readonly height: number }> {
  const outDims = getRotatedDimensions(sourceWidth, sourceHeight, transform.rotation);
  const canvas = document.createElement("canvas");
  canvas.width = outDims.width;
  canvas.height = outDims.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Failed to acquire 2D canvas context.");
  }

  drawTransformedSource(ctx, source, sourceWidth, sourceHeight, transform);
  const blob = await canvasToBlob(canvas, format, quality);
  return { blob, width: outDims.width, height: outDims.height };
}

function canvasToBlob(canvas: HTMLCanvasElement, format: OutputImageFormat, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const q = format === "image/png" ? undefined : Math.min(1, Math.max(0.1, quality));
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Canvas failed to encode ${format}.`));
          return;
        }
        resolve(blob);
      },
      format,
      q,
    );
  });
}

async function decodeBlobToImageSource(
  blob: Blob,
): Promise<{ readonly source: CanvasImageSource; readonly width: number; readonly height: number; readonly dispose: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      dispose: () => bitmap.close(),
    };
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      dispose: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode captured image blob."));
    img.src = url;
  });
}

function safeReadTrackSettings(track: MediaStreamTrack) {
  try {
    return track.getSettings() as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function safeReadPhotoSettings(session: CameraSession): Promise<PhotoSettingsLike | null> {
  try {
    if (session.imageCapture && typeof session.imageCapture.getPhotoSettings === "function") {
      return await session.imageCapture.getPhotoSettings();
    }
  } catch {
    // Ignore hardware/driver errors during passive read
  }
  return null;
}

function normalizeMime(type: string): string {
  return type.toLowerCase().split(";")[0].trim();
}

function deduplicateFilename(filename: string, usedNames: ReadonlySet<string>): string {
  if (!usedNames.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot >= 0 ? filename.slice(0, dot) : filename;
  const ext = dot >= 0 ? filename.slice(dot) : "";
  let index = 2;
  while (usedNames.has(`${base}-${index}${ext}`)) {
    index += 1;
  }
  return `${base}-${index}${ext}`;
}

function createPhotoId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `photo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
