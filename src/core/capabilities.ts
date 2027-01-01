import type { EnvironmentCapabilities } from "./types";

export const CANDIDATE_VIDEO_MIME_TYPES: readonly string[] = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=av01,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=h264,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=hvc1",
  "video/mp4",
];

export const CANDIDATE_AUDIO_MIME_TYPES: readonly string[] = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
];

export interface ProbeEnvironment {
  readonly mediaDevices?: {
    readonly getUserMedia?: unknown;
    readonly getDisplayMedia?: unknown;
    readonly selectAudioOutput?: unknown;
    readonly getSupportedConstraints?: () => Record<string, boolean | undefined>;
  };
  readonly mediaRecorder?: {
    readonly isTypeSupported?: (mimeType: string) => boolean;
  };
  readonly imageCapture?: unknown;
  readonly captureController?: unknown;
  readonly audioWorklet?: unknown;
  readonly audioContextProto?: Record<string, unknown>;
  readonly htmlMediaElementProto?: Record<string, unknown>;
  readonly showDirectoryPicker?: unknown;
}

export function probeEnvironmentCapabilities(env: ProbeEnvironment = readBrowserProbeEnvironment()): EnvironmentCapabilities {
  const supportedConstraints = readSupportedConstraints(env.mediaDevices);
  const videoMimeTypes = CANDIDATE_VIDEO_MIME_TYPES.filter((mime) => safeIsTypeSupported(env.mediaRecorder, mime));
  const audioMimeTypes = CANDIDATE_AUDIO_MIME_TYPES.filter((mime) => safeIsTypeSupported(env.mediaRecorder, mime));

  return {
    getUserMedia: typeof env.mediaDevices?.getUserMedia === "function",
    getDisplayMedia: typeof env.mediaDevices?.getDisplayMedia === "function",
    imageCapture: typeof env.imageCapture === "function",
    captureController: typeof env.captureController === "function",
    audioWorklet: Boolean(env.audioWorklet),
    setSinkId: typeof env.audioContextProto?.setSinkId === "function" || typeof env.htmlMediaElementProto?.setSinkId === "function",
    selectAudioOutput: typeof env.mediaDevices?.selectAudioOutput === "function",
    showDirectoryPicker: typeof env.showDirectoryPicker === "function",
    videoMimeTypes,
    audioMimeTypes,
    supportedConstraints,
  };
}

export function stripAudioCodecFromMime(mimeType: string, isSupported?: (mime: string) => boolean): string {
  if (!mimeType) return "";
  const match = /^([^;]+);\s*codecs=([^;]+)$/i.exec(mimeType.trim());
  if (!match) return mimeType;

  const container = match[1];
  const videoCodecs = match[2]
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !isAudioCodecToken(t));

  if (videoCodecs.length === 0) return mimeType;
  const candidate = `${container};codecs=${videoCodecs.join(",")}`;
  if (!isSupported) return candidate;
  try {
    return isSupported(candidate) ? candidate : mimeType;
  } catch {
    return mimeType;
  }
}

function readSupportedConstraints(mediaDevices?: ProbeEnvironment["mediaDevices"]): Record<string, boolean> {
  if (!mediaDevices || typeof mediaDevices.getSupportedConstraints !== "function") {
    return {};
  }
  try {
    const raw = mediaDevices.getSupportedConstraints() ?? {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      out[k] = Boolean(v);
    }
    return out;
  } catch {
    return {};
  }
}

function safeIsTypeSupported(mediaRecorder: ProbeEnvironment["mediaRecorder"], mimeType: string): boolean {
  if (!mediaRecorder || typeof mediaRecorder.isTypeSupported !== "function") return false;
  try {
    return Boolean(mediaRecorder.isTypeSupported(mimeType));
  } catch {
    return false;
  }
}

function isAudioCodecToken(token: string): boolean {
  const lower = token.toLowerCase();
  return lower === "opus" || lower === "vorbis" || lower === "aac" || lower.startsWith("mp4a") || lower === "flac" || lower === "pcm";
}

function readBrowserProbeEnvironment(): ProbeEnvironment {
  const g = globalThis as unknown as Record<string, unknown>;
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as Record<string, unknown>) : undefined;
  const audioCtxCtor = (g.AudioContext ?? g.webkitAudioContext) as { prototype?: Record<string, unknown> } | undefined;
  const htmlMediaCtor = g.HTMLMediaElement as { prototype?: Record<string, unknown> } | undefined;

  return {
    mediaDevices: nav?.mediaDevices as ProbeEnvironment["mediaDevices"] | undefined,
    mediaRecorder: g.MediaRecorder as ProbeEnvironment["mediaRecorder"] | undefined,
    imageCapture: g.ImageCapture,
    captureController: g.CaptureController,
    audioWorklet: g.AudioWorklet,
    audioContextProto: audioCtxCtor?.prototype,
    htmlMediaElementProto: htmlMediaCtor?.prototype,
    showDirectoryPicker: g.showDirectoryPicker,
  };
}
