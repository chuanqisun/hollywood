import { deriveFileExtension } from "./api-probe";
import type { ExtendedMediaTrackSettings, RecordedClip, RecordingSettings, TransformRecordMode, VideoTransform } from "./camera-types";

export interface ClipFilenameOptions {
  readonly sessionTimestamp: string;
  readonly cameraIndex: number;
  readonly cameraLabel: string;
  readonly mimeType: string;
  readonly transformMode: TransformRecordMode;
}

export interface SessionManifestClipEntry {
  readonly id: string;
  readonly cameraId: string;
  readonly cameraLabel: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly hasAudio: boolean;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly ffmpegFilter: string | null;
  readonly recordedAtIso: string;
  readonly cameraSettingsSnapshot: ExtendedMediaTrackSettings;
}

export interface SessionManifest {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly createdAtIso: string;
  readonly storageMode: "folder" | "memory";
  readonly folderName: string | null;
  readonly recordingSettings: RecordingSettings;
  readonly clips: readonly SessionManifestClipEntry[];
}

export interface BuildSessionManifestOptions {
  readonly sessionId: string;
  readonly createdAtIso: string;
  readonly storageMode: "folder" | "memory";
  readonly folderName: string | null;
  readonly recordingSettings: RecordingSettings;
  readonly clips: readonly RecordedClip[];
}

const MAX_SLUG_LENGTH = 42;

export function sanitizeFilenamePart(input: string, fallback = "camera"): string {
  const cleaned = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");

  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatTimestampForFilename(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-").slice(0, 19) + "Z";
}

export function buildClipFilename(options: ClipFilenameOptions): string {
  const slug = sanitizeFilenamePart(options.cameraLabel, `cam${options.cameraIndex}`);
  const ext = deriveFileExtension(options.mimeType);
  return `${options.sessionTimestamp}_cam${options.cameraIndex}_${slug}_${options.transformMode}.${ext}`;
}

export function buildSessionManifest(options: BuildSessionManifestOptions): SessionManifest {
  return {
    schemaVersion: 1,
    sessionId: options.sessionId,
    createdAtIso: options.createdAtIso,
    storageMode: options.storageMode,
    folderName: options.folderName,
    recordingSettings: { ...options.recordingSettings },
    clips: options.clips.map((clip) => ({
      id: clip.id,
      cameraId: clip.cameraId,
      cameraLabel: clip.cameraLabel,
      filename: clip.filename,
      mimeType: clip.mimeType,
      sizeBytes: clip.sizeBytes,
      durationMs: clip.durationMs,
      width: clip.width,
      height: clip.height,
      frameRate: clip.frameRate,
      hasAudio: clip.hasAudio,
      transform: { ...clip.transform },
      transformMode: clip.transformMode,
      ffmpegFilter: clip.ffmpegFilter,
      recordedAtIso: clip.recordedAtIso,
      cameraSettingsSnapshot: { ...clip.cameraSettingsSnapshot },
    })),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const tenths = Math.floor((safeMs % 1000) / 100);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad2 = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${tenths}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}.${tenths}`;
}
