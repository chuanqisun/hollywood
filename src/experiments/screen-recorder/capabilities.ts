import type { ArtifactKind, CapabilityReport, CaptureControllerConstructorLike, CaptureControllerProbe, CodecSupportItem, DisplayConstraintKey } from "./types";

export const PROBED_DISPLAY_CONSTRAINTS: readonly DisplayConstraintKey[] = [
  "displaySurface",
  "cursor",
  "logicalSurface",
  "suppressLocalAudioPlayback",
  "restrictOwnAudio",
  "frameRate",
  "width",
  "height",
  "resizeMode",
];

export const PROBED_VIDEO_CODECS: readonly { readonly mimeType: string; readonly label: string }[] = [
  { mimeType: "video/webm;codecs=vp9,opus", label: "WebM (VP9 + Opus)" },
  { mimeType: "video/webm;codecs=av01,opus", label: "WebM (AV1 + Opus)" },
  { mimeType: "video/webm;codecs=vp8,opus", label: "WebM (VP8 + Opus)" },
  { mimeType: "video/webm;codecs=h264,opus", label: "WebM (H.264 + Opus)" },
  { mimeType: "video/webm", label: "WebM (Default)" },
  { mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", label: "MP4 (H.264 + AAC)" },
  { mimeType: "video/mp4;codecs=hvc1", label: "MP4 (HEVC / H.265)" },
  { mimeType: "video/mp4", label: "MP4 (Default)" },
];

export const PROBED_AUDIO_CODECS: readonly { readonly mimeType: string; readonly label: string }[] = [
  { mimeType: "audio/webm;codecs=opus", label: "WebM Audio (Opus)" },
  { mimeType: "audio/webm", label: "WebM Audio (Default)" },
  { mimeType: "audio/mp4;codecs=mp4a.40.2", label: "MP4 Audio (AAC)" },
  { mimeType: "audio/ogg;codecs=opus", label: "Ogg Audio (Opus)" },
];

export interface ProbeEnvironment {
  readonly mediaDevices?: {
    readonly getDisplayMedia?: unknown;
    readonly getSupportedConstraints?: () => Record<string, boolean | undefined>;
  };
  readonly captureControllerCtor?: CaptureControllerConstructorLike;
  readonly cropTarget?: { readonly fromElement?: unknown };
  readonly restrictionTarget?: { readonly fromElement?: unknown };
  readonly mediaRecorderIsTypeSupported?: (mimeType: string) => boolean;
  readonly videoEncoder?: unknown;
  readonly showDirectoryPicker?: unknown;
  readonly storageGetDirectory?: unknown;
}

export function probeCapabilities(env: ProbeEnvironment = readBrowserEnvironment()): CapabilityReport {
  const getDisplayMedia = typeof env.mediaDevices?.getDisplayMedia === "function";
  const captureController = probeCaptureController(env.captureControllerCtor);
  const regionCapture = typeof env.cropTarget?.fromElement === "function";
  const elementCapture = typeof env.restrictionTarget?.fromElement === "function";
  const supportedConstraints = probeSupportedConstraints(env.mediaDevices);
  const isTypeSupported = env.mediaRecorderIsTypeSupported;

  const videoCodecs: CodecSupportItem[] = PROBED_VIDEO_CODECS.map((item) => ({
    ...item,
    supported: safeIsTypeSupported(isTypeSupported, item.mimeType),
  }));

  const audioCodecs: CodecSupportItem[] = PROBED_AUDIO_CODECS.map((item) => ({
    ...item,
    supported: safeIsTypeSupported(isTypeSupported, item.mimeType),
  }));

  return {
    getDisplayMedia,
    captureController,
    regionCapture,
    elementCapture,
    supportedConstraints,
    videoCodecs,
    audioCodecs,
    webCodecsVideoEncoder: typeof env.videoEncoder === "function",
    showDirectoryPicker: typeof env.showDirectoryPicker === "function",
    opfs: typeof env.storageGetDirectory === "function",
  };
}

export function selectPreferredVideoMimeType(codecs: readonly CodecSupportItem[]): string {
  const firstSupported = codecs.find((codec) => codec.supported);
  return firstSupported ? firstSupported.mimeType : "";
}

export function selectPreferredAudioMimeType(codecs: readonly CodecSupportItem[]): string {
  const firstSupported = codecs.find((codec) => codec.supported);
  return firstSupported ? firstSupported.mimeType : "";
}

export function stripAudioCodecFromVideoMime(mimeType: string, isTypeSupported?: (mime: string) => boolean): string {
  if (!mimeType) return "";
  const match = /^([^;]+);\s*codecs=([^;]+)$/i.exec(mimeType.trim());
  if (!match) return mimeType;

  const container = match[1];
  const codecTokens = match[2]
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !isAudioCodecToken(token));

  if (codecTokens.length === 0) return mimeType;

  const candidate = `${container};codecs=${codecTokens.join(",")}`;
  if (!isTypeSupported) return candidate;
  return safeIsTypeSupported(isTypeSupported, candidate) ? candidate : mimeType;
}

export function resolveFileExtension(mimeType: string, kind: ArtifactKind): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("mp4")) {
    return kind === "audio" ? "m4a" : "mp4";
  }
  if (normalized.includes("ogg")) {
    return "ogg";
  }
  if (normalized.includes("x-matroska") || normalized.includes("mkv")) {
    return "mkv";
  }
  return "webm";
}

function probeCaptureController(ctor: CaptureControllerConstructorLike | undefined): CaptureControllerProbe {
  if (typeof ctor !== "function" || !ctor.prototype) {
    return {
      supported: false,
      setFocusBehavior: false,
      increaseZoomLevel: false,
      decreaseZoomLevel: false,
      resetZoomLevel: false,
      getSupportedZoomLevels: false,
      forwardWheel: false,
      zoomLevel: false,
    };
  }

  const proto = ctor.prototype;
  return {
    supported: true,
    setFocusBehavior: typeof proto.setFocusBehavior === "function",
    increaseZoomLevel: typeof proto.increaseZoomLevel === "function",
    decreaseZoomLevel: typeof proto.decreaseZoomLevel === "function",
    resetZoomLevel: typeof proto.resetZoomLevel === "function",
    getSupportedZoomLevels: typeof proto.getSupportedZoomLevels === "function",
    forwardWheel: typeof proto.forwardWheel === "function",
    zoomLevel: "zoomLevel" in proto || Object.getOwnPropertyDescriptor(proto, "zoomLevel") !== undefined,
  };
}

function probeSupportedConstraints(mediaDevices?: ProbeEnvironment["mediaDevices"]): Record<DisplayConstraintKey, boolean> {
  let raw: Record<string, boolean | undefined> = {};
  if (typeof mediaDevices?.getSupportedConstraints === "function") {
    try {
      raw = mediaDevices.getSupportedConstraints() ?? {};
    } catch {
      raw = {};
    }
  }
  const result = {} as Record<DisplayConstraintKey, boolean>;
  for (const key of PROBED_DISPLAY_CONSTRAINTS) {
    result[key] = Boolean(raw[key]);
  }
  return result;
}

function safeIsTypeSupported(fn: ((mimeType: string) => boolean) | undefined, mimeType: string): boolean {
  if (typeof fn !== "function") return false;
  try {
    return Boolean(fn(mimeType));
  } catch {
    return false;
  }
}

function isAudioCodecToken(token: string): boolean {
  const lower = token.toLowerCase();
  return lower === "opus" || lower === "vorbis" || lower === "aac" || lower.startsWith("mp4a") || lower === "flac" || lower === "pcm";
}

function readBrowserEnvironment(): ProbeEnvironment {
  const g = globalThis as unknown as Record<string, unknown>;
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as Record<string, unknown>) : undefined;
  const mediaDevices = nav?.mediaDevices as ProbeEnvironment["mediaDevices"] | undefined;
  const storage = nav?.storage as { getDirectory?: unknown } | undefined;
  const mediaRecorder = g.MediaRecorder as { isTypeSupported?: (mime: string) => boolean } | undefined;

  return {
    mediaDevices,
    captureControllerCtor: g.CaptureController as CaptureControllerConstructorLike | undefined,
    cropTarget: g.CropTarget as { fromElement?: unknown } | undefined,
    restrictionTarget: g.RestrictionTarget as { fromElement?: unknown } | undefined,
    mediaRecorderIsTypeSupported: typeof mediaRecorder?.isTypeSupported === "function" ? (mime) => mediaRecorder.isTypeSupported!(mime) : undefined,
    videoEncoder: g.VideoEncoder,
    showDirectoryPicker: g.showDirectoryPicker,
    storageGetDirectory: storage?.getDirectory,
  };
}
