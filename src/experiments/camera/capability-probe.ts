import type { CapabilityProbeReport, ImageCaptureConstructorLike, ProbeItem, TrackControlKey } from "./types";

export const PROBED_CAMERA_CONSTRAINTS: readonly TrackControlKey[] = [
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
];

export interface ProbeEnvironment {
  readonly ImageCapture?: ImageCaptureConstructorLike;
  readonly createImageBitmap?: unknown;
  readonly OffscreenCanvas?: unknown;
  readonly showDirectoryPicker?: unknown;
  readonly mediaDevices?: {
    readonly getSupportedConstraints?: () => object;
  };
}

export function probeCameraEnvironment(env: ProbeEnvironment = getBrowserProbeEnvironment()): CapabilityProbeReport {
  const imageCaptureCtor = env.ImageCapture;
  const proto = imageCaptureCtor?.prototype;

  const apiItems: ProbeItem[] = [
    {
      name: "window.ImageCapture",
      category: "api",
      supported: typeof imageCaptureCtor === "function",
      detail: typeof imageCaptureCtor === "function" ? "Constructor available" : "Not available — canvas fallback will be used",
    },
    {
      name: "ImageCapture.prototype.takePhoto",
      category: "api",
      supported: typeof proto?.takePhoto === "function",
      detail: typeof proto?.takePhoto === "function" ? "Full-resolution still photo capture supported" : "Unavailable",
    },
    {
      name: "ImageCapture.prototype.grabFrame",
      category: "api",
      supported: typeof proto?.grabFrame === "function",
      detail: typeof proto?.grabFrame === "function" ? "ImageBitmap frame grab supported" : "Unavailable",
    },
    {
      name: "ImageCapture.prototype.getPhotoCapabilities",
      category: "api",
      supported: typeof proto?.getPhotoCapabilities === "function",
      detail: typeof proto?.getPhotoCapabilities === "function" ? "Still photo capability inspection supported" : "Unavailable",
    },
    {
      name: "ImageCapture.prototype.getPhotoSettings",
      category: "api",
      supported: typeof proto?.getPhotoSettings === "function",
      detail: typeof proto?.getPhotoSettings === "function" ? "Still photo settings inspection supported" : "Unavailable",
    },
    {
      name: "createImageBitmap",
      category: "api",
      supported: typeof env.createImageBitmap === "function",
      detail: typeof env.createImageBitmap === "function" ? "Async Blob decoding for transform/re-encode available" : "Unavailable",
    },
    {
      name: "OffscreenCanvas",
      category: "api",
      supported: typeof env.OffscreenCanvas === "function",
      detail: typeof env.OffscreenCanvas === "function" ? "OffscreenCanvas available" : "Unavailable",
    },
    {
      name: "window.showDirectoryPicker",
      category: "api",
      supported: typeof env.showDirectoryPicker === "function",
      detail: typeof env.showDirectoryPicker === "function" ? "Save All to Folder available" : "Unavailable — use per-photo download or manifest",
    },
  ];

  const rawSupportedConstraints = readSupportedConstraints(env);

  const constraintItems: ProbeItem[] = PROBED_CAMERA_CONSTRAINTS.map((key) => {
    const supported = rawSupportedConstraints[key] === true;
    return {
      name: key,
      category: "constraint",
      supported,
      detail: supported ? "Reported by getSupportedConstraints()" : "Not listed in getSupportedConstraints()",
    };
  });

  const all = [...apiItems, ...constraintItems];
  const supportedCount = all.filter((item) => item.supported).length;

  return {
    probedAtIso: new Date().toISOString(),
    apiItems,
    constraintItems,
    rawSupportedConstraints,
    supportedCount,
    totalCount: all.length,
  };
}

function getBrowserProbeEnvironment(): ProbeEnvironment {
  const g = globalThis as unknown as Record<string, unknown>;
  return {
    ImageCapture: g.ImageCapture as ImageCaptureConstructorLike | undefined,
    createImageBitmap: g.createImageBitmap,
    OffscreenCanvas: g.OffscreenCanvas,
    showDirectoryPicker: g.showDirectoryPicker,
    mediaDevices: typeof navigator !== "undefined" ? (navigator.mediaDevices as unknown as ProbeEnvironment["mediaDevices"]) : undefined,
  };
}

function readSupportedConstraints(env: ProbeEnvironment): Record<string, boolean> {
  try {
    const fn = env.mediaDevices?.getSupportedConstraints;
    if (typeof fn !== "function") return {};
    const result = fn.call(env.mediaDevices);
    const normalized: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(result)) {
      normalized[key] = Boolean(val);
    }
    return normalized;
  } catch {
    return {};
  }
}
