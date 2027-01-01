import type {
  CapturedPhoto,
  CapturedPhotoSettingsSnapshot,
  GalleryManifest,
  ManifestPhotoEntry,
  OutputImageFormat,
  PhotoSettingsLike,
  TrackSettingsMap,
} from "./types";

const FORMAT_EXTENSIONS: Record<OutputImageFormat, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function getExtensionForMimeType(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  if (normalized in FORMAT_EXTENSIONS) {
    return FORMAT_EXTENSIONS[normalized as OutputImageFormat];
  }
  if (normalized === "image/jpg") return "jpg";
  if (normalized === "image/avif") return "avif";
  return "bin";
}

export function sanitizeFilenameSegment(input: string, fallback = "camera"): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return cleaned || fallback;
}

export function formatTimestampForFilename(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    "-",
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    "-",
    pad(date.getUTCMilliseconds(), 3),
  ].join("");
}

export function buildPhotoFilename(params: {
  readonly cameraLabel: string;
  readonly capturedAt: Date;
  readonly mimeType: string;
  readonly burstIndex?: number | null;
  readonly burstTotal?: number | null;
}): string {
  const slug = sanitizeFilenameSegment(params.cameraLabel, "camera");
  const stamp = formatTimestampForFilename(params.capturedAt);
  const ext = getExtensionForMimeType(params.mimeType);
  const burstSuffix =
    params.burstIndex !== null && params.burstIndex !== undefined && params.burstTotal !== null && params.burstTotal !== undefined && params.burstTotal > 1
      ? `-b${params.burstIndex}of${params.burstTotal}`
      : "";
  return `photo-${slug}-${stamp}${burstSuffix}.${ext}`;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Returns the delay offset (in ms from burst start) for each shot in a burst sequence.
 */
export function buildBurstSchedule(shotCount: number, intervalMs: number): readonly number[] {
  const safeCount = Math.max(1, Math.floor(shotCount));
  const safeInterval = Math.max(0, Math.floor(intervalMs));
  const offsets: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    offsets.push(i * safeInterval);
  }
  return offsets;
}

export function extractSettingsSnapshot(trackSettings: TrackSettingsMap | null, photoSettings: PhotoSettingsLike | null): CapturedPhotoSettingsSnapshot {
  return {
    trackSettings: trackSettings ? { ...trackSettings } : null,
    photoSettings: photoSettings ? { ...photoSettings } : null,
  };
}

export function buildGalleryManifest(photos: readonly CapturedPhoto[], exportedAt: Date = new Date()): GalleryManifest {
  const entries: ManifestPhotoEntry[] = photos.map((photo) => ({
    id: photo.id,
    filename: photo.filename,
    cameraId: photo.cameraId,
    deviceId: photo.deviceId,
    cameraLabel: photo.cameraLabel,
    mimeType: photo.mimeType,
    byteSize: photo.byteSize,
    width: photo.width,
    height: photo.height,
    sourceWidth: photo.sourceWidth,
    sourceHeight: photo.sourceHeight,
    requestedEngine: photo.requestedEngine,
    actualEngine: photo.actualEngine,
    reencoded: photo.reencoded,
    fallbackReason: photo.fallbackReason,
    transform: { ...photo.transform },
    transformAppliedToFile: photo.transformAppliedToFile,
    capturedAtIso: photo.capturedAtIso,
    burstIndex: photo.burstIndex,
    burstTotal: photo.burstTotal,
    settingsSnapshot: photo.settingsSnapshot,
  }));

  return {
    schemaVersion: 1,
    exportedAtIso: exportedAt.toISOString(),
    photoCount: entries.length,
    photos: entries,
  };
}
