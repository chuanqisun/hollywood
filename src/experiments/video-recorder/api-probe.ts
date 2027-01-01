export interface ConstraintSupportEntry {
  readonly key: CameraConstraintKey;
  readonly supported: boolean;
}

export interface CodecSupportEntry {
  readonly mimeType: string;
  readonly label: string;
  readonly extension: "webm" | "mp4";
  readonly supported: boolean;
}

export type PtzPermissionStatus = "granted" | "prompt" | "denied" | "unsupported" | "error";

export interface FeatureProbeItem {
  readonly id: string;
  readonly label: string;
  readonly supported: boolean;
  readonly detail: string;
}

export interface EnvironmentProbeResult {
  readonly constraints: readonly ConstraintSupportEntry[];
  readonly supportedConstraintCount: number;
  readonly codecs: readonly CodecSupportEntry[];
  readonly supportedCodecs: readonly CodecSupportEntry[];
  readonly features: readonly FeatureProbeItem[];
  readonly ptzPermissionStatus: PtzPermissionStatus;
  readonly ptzPermissionDetail: string;
  readonly supportsShowDirectoryPicker: boolean;
  readonly probedAtIso: string;
}

export interface ProbeEnvironmentDeps {
  readonly getSupportedConstraints?: () => Record<string, boolean | undefined>;
  readonly isTypeSupported?: (mimeType: string) => boolean;
  readonly hasVideoEncoder?: boolean;
  readonly hasMediaStreamTrackProcessor?: boolean;
  readonly hasShowDirectoryPicker?: boolean;
  readonly hasOpfs?: boolean;
  readonly hasRequestVideoFrameCallback?: boolean;
  readonly queryPtzPermission?: () => Promise<PermissionState>;
}

export const PROBED_CONSTRAINT_KEYS = [
  "width",
  "height",
  "frameRate",
  "aspectRatio",
  "facingMode",
  "resizeMode",
  "focusMode",
  "focusDistance",
  "exposureMode",
  "exposureTime",
  "exposureCompensation",
  "iso",
  "whiteBalanceMode",
  "colorTemperature",
  "brightness",
  "contrast",
  "saturation",
  "sharpness",
  "zoom",
  "pan",
  "tilt",
  "torch",
  "backgroundBlur",
  "eyeGazeCorrection",
  "faceFraming",
] as const;

export type CameraConstraintKey = (typeof PROBED_CONSTRAINT_KEYS)[number];

export const PROBED_VIDEO_CODECS: readonly { readonly mimeType: string; readonly label: string }[] = [
  { mimeType: "video/webm;codecs=av01", label: "WebM · AV1" },
  { mimeType: "video/webm;codecs=vp9", label: "WebM · VP9" },
  { mimeType: "video/webm;codecs=vp8", label: "WebM · VP8" },
  { mimeType: "video/webm;codecs=h264", label: "WebM · H.264" },
  { mimeType: "video/webm", label: "WebM · Default" },
  { mimeType: "video/mp4;codecs=avc1.42E01E", label: "MP4 · H.264 Baseline" },
  { mimeType: "video/mp4;codecs=avc1.640028", label: "MP4 · H.264 High" },
  { mimeType: "video/mp4;codecs=hvc1", label: "MP4 · HEVC (H.265)" },
  { mimeType: "video/mp4;codecs=vp09", label: "MP4 · VP9" },
  { mimeType: "video/mp4;codecs=av01", label: "MP4 · AV1" },
  { mimeType: "video/mp4", label: "MP4 · Default" },
];

export function deriveFileExtension(mimeType: string): "mp4" | "webm" {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith("video/mp4") || lower.includes("/mp4")) {
    return "mp4";
  }
  return "webm";
}

export function probeCodecs(isTypeSupported?: (mimeType: string) => boolean): readonly CodecSupportEntry[] {
  const checker =
    isTypeSupported ??
    ((mime: string) => typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(mime));

  return PROBED_VIDEO_CODECS.map(({ mimeType, label }) => {
    let supported = false;
    try {
      supported = Boolean(checker(mimeType));
    } catch {
      supported = false;
    }
    return {
      mimeType,
      label,
      extension: deriveFileExtension(mimeType),
      supported,
    };
  });
}

export function pickDefaultMimeType(codecs: readonly CodecSupportEntry[]): string {
  const preferredOrder = [
    "video/webm;codecs=vp9",
    "video/mp4;codecs=avc1.640028",
    "video/mp4;codecs=avc1.42E01E",
    "video/webm;codecs=h264",
    "video/webm;codecs=vp8",
    "video/webm;codecs=av01",
    "video/webm",
    "video/mp4",
  ];
  const supportedMap = new Map(codecs.filter((c) => c.supported).map((c) => [c.mimeType, c]));
  for (const preferred of preferredOrder) {
    if (supportedMap.has(preferred)) return preferred;
  }
  const firstSupported = codecs.find((c) => c.supported);
  return firstSupported ? firstSupported.mimeType : "";
}

export function probeSupportedConstraints(getSupportedConstraints?: () => Record<string, boolean | undefined>): readonly ConstraintSupportEntry[] {
  let raw: Record<string, boolean | undefined> = {};
  try {
    if (getSupportedConstraints) {
      raw = getSupportedConstraints() ?? {};
    } else if (typeof navigator !== "undefined" && navigator.mediaDevices && typeof navigator.mediaDevices.getSupportedConstraints === "function") {
      raw = navigator.mediaDevices.getSupportedConstraints() as Record<string, boolean | undefined>;
    }
  } catch {
    raw = {};
  }

  return PROBED_CONSTRAINT_KEYS.map((key) => ({
    key,
    supported: Boolean(raw[key]),
  }));
}

export async function probeEnvironment(deps: ProbeEnvironmentDeps = {}): Promise<EnvironmentProbeResult> {
  const constraints = probeSupportedConstraints(deps.getSupportedConstraints);
  const codecs = probeCodecs(deps.isTypeSupported);
  const supportedCodecs = codecs.filter((c) => c.supported);

  const globalObj = globalThis as Record<string, unknown>;
  const hasVideoEncoder = deps.hasVideoEncoder ?? typeof globalObj["VideoEncoder"] === "function";
  const hasMediaStreamTrackProcessor = deps.hasMediaStreamTrackProcessor ?? typeof globalObj["MediaStreamTrackProcessor"] === "function";
  const hasShowDirectoryPicker = deps.hasShowDirectoryPicker ?? typeof globalObj["showDirectoryPicker"] === "function";
  const hasOpfs = deps.hasOpfs ?? (typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function");
  const hasRequestVideoFrameCallback =
    deps.hasRequestVideoFrameCallback ??
    (typeof HTMLVideoElement !== "undefined" && typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function");

  const ptzResult = await queryPtzPermissionSafe(deps.queryPtzPermission);

  const features: readonly FeatureProbeItem[] = [
    {
      id: "video-encoder",
      label: "VideoEncoder (WebCodecs)",
      supported: hasVideoEncoder,
      detail: hasVideoEncoder ? "Available" : "Not exposed",
    },
    {
      id: "track-processor",
      label: "MediaStreamTrackProcessor",
      supported: hasMediaStreamTrackProcessor,
      detail: hasMediaStreamTrackProcessor ? "Available (Breakout Box)" : "Not exposed",
    },
    {
      id: "dir-picker",
      label: "showDirectoryPicker (FS Access)",
      supported: hasShowDirectoryPicker,
      detail: hasShowDirectoryPicker ? "Direct-to-folder streaming ready" : "Fallback: in-memory Blob download",
    },
    {
      id: "opfs",
      label: "OPFS (storage.getDirectory)",
      supported: hasOpfs,
      detail: hasOpfs ? "Origin Private File System ready" : "Not exposed",
    },
    {
      id: "rvfc",
      label: "requestVideoFrameCallback",
      supported: hasRequestVideoFrameCallback,
      detail: hasRequestVideoFrameCallback ? "Frame-accurate baked canvas loop" : "Fallback: requestAnimationFrame",
    },
    {
      id: "ptz-permission",
      label: "PTZ Permission Query",
      supported: ptzResult.status !== "unsupported" && ptzResult.status !== "error",
      detail: ptzResult.detail,
    },
  ];

  return {
    constraints,
    supportedConstraintCount: constraints.filter((c) => c.supported).length,
    codecs,
    supportedCodecs,
    features,
    ptzPermissionStatus: ptzResult.status,
    ptzPermissionDetail: ptzResult.detail,
    supportsShowDirectoryPicker: hasShowDirectoryPicker,
    probedAtIso: new Date().toISOString(),
  };
}

async function queryPtzPermissionSafe(
  customQuery?: () => Promise<PermissionState>,
): Promise<{ readonly status: PtzPermissionStatus; readonly detail: string }> {
  if (customQuery) {
    try {
      const state = await customQuery();
      return { status: state, detail: `Permission state: ${state}` };
    } catch (err) {
      return { status: "error", detail: formatProbeError(err) };
    }
  }

  if (typeof navigator === "undefined" || !navigator.permissions || typeof navigator.permissions.query !== "function") {
    return { status: "unsupported", detail: "Permissions API unavailable" };
  }

  try {
    const descriptor = { name: "camera", panTiltZoom: true } as unknown as PermissionDescriptor;
    const status = await navigator.permissions.query(descriptor);
    return { status: status.state, detail: `Permission state: ${status.state}` };
  } catch (err) {
    const message = formatProbeError(err);
    const isUnsupported = message.toLowerCase().includes("not supported") || message.toLowerCase().includes("pantiltzoom") || err instanceof TypeError;
    return {
      status: isUnsupported ? "unsupported" : "error",
      detail: message,
    };
  }
}

function formatProbeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}
