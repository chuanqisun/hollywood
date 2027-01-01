import type { PhotoFormat, RecordedStem, SourceKind } from "./types";

export interface SessionManifest {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationMs: number;
  readonly stems: readonly SessionManifestStem[];
}

export interface SessionManifestStem {
  readonly filename: string;
  readonly sourceId: string;
  readonly sourceKind: SourceKind;
  readonly sourceLabel: string;
  readonly trackKind: "video" | "audio" | "muxed";
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly transform?: {
    readonly flipH: boolean;
    readonly flipV: boolean;
    readonly rotation: number;
    readonly mode: "raw" | "baked";
    readonly ffmpegFilter: string | null;
  };
  readonly width?: number;
  readonly height?: number;
  readonly sampleRate?: number;
  readonly channelCount?: number;
}

export function sanitizeFilenamePart(input: string, fallback = "source"): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function createSessionStamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function resolveMediaExtension(mimeType: string, trackKind: "video" | "audio" | "muxed"): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("wav")) return "wav";
  if (lower.includes("mp4")) return trackKind === "audio" ? "m4a" : "mp4";
  if (lower.includes("ogg")) return "ogg";
  if (lower.includes("x-matroska") || lower.includes("mkv")) return "mkv";
  return "webm";
}

export function resolvePhotoExtension(format: PhotoFormat | string): string {
  const lower = format.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  return "png";
}

export function buildStemFilename(sessionId: string, sourceLabel: string, trackKind: "video" | "audio" | "muxed", mimeType: string, suffix?: string): string {
  const safeLabel = sanitizeFilenamePart(sourceLabel, "track");
  const safeSuffix = suffix ? `-${sanitizeFilenamePart(suffix)}` : "";
  const ext = resolveMediaExtension(mimeType, trackKind);
  return `${sessionId}_${safeLabel}${safeSuffix}.${ext}`;
}

export function buildPhotoFilename(sourceLabel: string, format: PhotoFormat | string, date: Date = new Date()): string {
  const stamp = createSessionStamp(date);
  const safeLabel = sanitizeFilenamePart(sourceLabel, "camera");
  const ext = resolvePhotoExtension(format);
  return `${stamp}_${safeLabel}.${ext}`;
}

export function buildSessionManifest(params: {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationMs: number;
  readonly stems: readonly RecordedStem[];
}): SessionManifest {
  return {
    schemaVersion: 1,
    sessionId: params.sessionId,
    startedAtIso: params.startedAtIso,
    endedAtIso: params.endedAtIso,
    durationMs: params.durationMs,
    stems: params.stems.map((stem) => ({
      filename: stem.filename,
      sourceId: stem.sourceId,
      sourceKind: stem.sourceKind,
      sourceLabel: stem.sourceLabel,
      trackKind: stem.trackKind,
      mimeType: stem.mimeType,
      sizeBytes: stem.sizeBytes,
      durationMs: stem.durationMs,
      ...(stem.transform && stem.transformMode
        ? {
            transform: {
              flipH: stem.transform.flipH,
              flipV: stem.transform.flipV,
              rotation: stem.transform.rotation,
              mode: stem.transformMode,
              ffmpegFilter: stem.ffmpegFilter ?? null,
            },
          }
        : {}),
      ...(stem.width !== undefined ? { width: stem.width } : {}),
      ...(stem.height !== undefined ? { height: stem.height } : {}),
      ...(stem.sampleRate !== undefined ? { sampleRate: stem.sampleRate } : {}),
      ...(stem.channelCount !== undefined ? { channelCount: stem.channelCount } : {}),
    })),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}
