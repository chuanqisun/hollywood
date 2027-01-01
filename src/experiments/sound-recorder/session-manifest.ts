import type { RecordingEngine, RecordingStem, SessionManifest, SourceKind } from "./types";

const MAX_FILENAME_PART_LENGTH = 48;

export function sanitizeFilenamePart(input: string, fallback = "track"): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, MAX_FILENAME_PART_LENGTH)
    .replace(/[._-]+$/g, "");

  return cleaned.length > 0 ? cleaned : fallback;
}

export function extensionForRecording(engine: RecordingEngine, mimeType: string): string {
  if (engine === "pcm-wav") return "wav";
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("mp4") || normalized.includes("m4a") || normalized.includes("aac")) return "m4a";
  if (normalized.includes("wav")) return "wav";
  return "webm";
}

export function buildStemFilename(params: {
  readonly sessionId: string;
  readonly index: number;
  readonly sourceLabel: string;
  readonly sourceKind: SourceKind;
  readonly engine: RecordingEngine;
  readonly mimeType: string;
}): string {
  const trackNum = String(params.index + 1).padStart(2, "0");
  const safeSession = sanitizeFilenamePart(params.sessionId, "session");
  const safeLabel = sanitizeFilenamePart(params.sourceLabel, params.sourceKind);
  const ext = extensionForRecording(params.engine, params.mimeType);
  return `${safeSession}__${trackNum}-${params.sourceKind}-${safeLabel}.${ext}`;
}

export function createSessionId(now = new Date(), randomSuffix?: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate()), "-", pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join(
    "",
  );
  const suffix = randomSuffix ?? Math.random().toString(36).slice(2, 6);
  return `rec-${stamp}-${sanitizeFilenamePart(suffix, "0000")}`;
}

export function buildSessionManifest(params: {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly stoppedAtIso: string;
  readonly durationMs: number;
  readonly engine: RecordingEngine;
  readonly stems: readonly RecordingStem[];
}): SessionManifest {
  return {
    schemaVersion: 1,
    sessionId: params.sessionId,
    startedAtIso: params.startedAtIso,
    startedAtPerfMs: params.startedAtPerfMs,
    stoppedAtIso: params.stoppedAtIso,
    durationMs: params.durationMs,
    engine: params.engine,
    stemCount: params.stems.length,
    stems: params.stems.map((stem) => ({
      id: stem.id,
      sourceId: stem.sourceId,
      sourceLabel: stem.sourceLabel,
      sourceKind: stem.sourceKind,
      fileName: stem.fileName,
      mimeType: stem.mimeType,
      engine: stem.engine,
      sizeBytes: stem.sizeBytes,
      durationMs: stem.durationMs,
      startedAtIso: stem.startedAtIso,
      startedAtPerfMs: stem.startedAtPerfMs,
      stoppedAtIso: stem.stoppedAtIso,
      sampleRate: stem.sampleRate,
      channelCount: stem.channelCount,
      bitDepth: stem.bitDepth,
      audioBitsPerSecond: stem.audioBitsPerSecond,
      recordProcessed: stem.recordProcessed,
      gainAtStart: stem.gainAtStart,
      trackSettings: stem.trackSettings,
    })),
  };
}

export function serializeSessionManifest(manifest: SessionManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safeMs % 1000) / 100);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
