import type { ArtifactKind, RecorderConfig, SessionManifest, SessionManifestFile, SessionManifestSurface } from "./types";

export interface BuildFilenameParams {
  readonly sessionStamp: string;
  readonly surfaceLabel: string;
  readonly surfaceIndex: number;
  readonly kind: ArtifactKind;
  readonly extension: string;
}

export interface BuildSessionManifestParams {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly stoppedAtIso: string;
  readonly durationMs: number;
  readonly recorderConfig: RecorderConfig;
  readonly userAgent: string;
  readonly surfaces: readonly SessionManifestSurface[];
  readonly files: readonly SessionManifestFile[];
}

export function sanitizeFilename(raw: string, fallback = "surface"): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .slice(0, 64);

  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatSessionTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

export function buildArtifactFilename(params: BuildFilenameParams): string {
  const idx = String(params.surfaceIndex + 1).padStart(2, "0");
  const slug = sanitizeFilename(params.surfaceLabel, `surface-${idx}`);
  const cleanExt = params.extension.replace(/^\.+/, "") || "webm";
  return `${params.sessionStamp}_${idx}_${slug}_${params.kind}.${cleanExt}`;
}

export function buildSessionManifest(params: BuildSessionManifestParams): SessionManifest {
  return {
    schemaVersion: 1,
    sessionId: params.sessionId,
    startedAtIso: params.startedAtIso,
    stoppedAtIso: params.stoppedAtIso,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    recorderConfig: { ...params.recorderConfig },
    userAgent: params.userAgent,
    surfaces: params.surfaces.map((surface) => ({ ...surface, transform: { ...surface.transform } })),
    files: params.files.map((file) => ({ ...file })),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function formatDurationMs(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const totalTenths = Math.floor(clamped / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);

  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}.${tenths}` : `${mm}:${ss}.${tenths}`;
}
