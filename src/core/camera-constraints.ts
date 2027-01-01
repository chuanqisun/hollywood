import type { CameraControlValues, PhotoCapabilitiesSummary, PhotoSettingsInput, RangeSpec, VideoFormatPreset } from "./types";

export type CameraControlKey = keyof CameraControlValues;

export interface CameraControlDescriptor {
  readonly key: CameraControlKey;
  readonly label: string;
  readonly group: "focus" | "exposure" | "color" | "optics";
  readonly kind: "enum" | "range" | "boolean";
  readonly unit?: string;
  readonly requiresManualModeKey?: "focusMode" | "exposureMode" | "whiteBalanceMode";
}

export interface ParsedCameraControl {
  readonly descriptor: CameraControlDescriptor;
  readonly supported: boolean;
  readonly options?: readonly string[];
  readonly range?: RangeSpec;
}

export const VIDEO_FORMAT_PRESETS: readonly VideoFormatPreset[] = [
  { id: "auto", label: "Auto" },
  { id: "2160p30", label: "4K 30fps", width: 3840, height: 2160, frameRate: 30 },
  { id: "1440p30", label: "1440p 30fps", width: 2560, height: 1440, frameRate: 30 },
  { id: "1080p60", label: "1080p 60fps", width: 1920, height: 1080, frameRate: 60 },
  { id: "1080p30", label: "1080p 30fps", width: 1920, height: 1080, frameRate: 30 },
  { id: "720p60", label: "720p 60fps", width: 1280, height: 720, frameRate: 60 },
  { id: "720p30", label: "720p 30fps", width: 1280, height: 720, frameRate: 30 },
];

export const CAMERA_CONTROL_DESCRIPTORS: readonly CameraControlDescriptor[] = [
  { key: "focusMode", label: "Focus Mode", group: "focus", kind: "enum" },
  { key: "focusDistance", label: "Focus Distance", group: "focus", kind: "range", unit: "m", requiresManualModeKey: "focusMode" },
  { key: "exposureMode", label: "Exposure Mode", group: "exposure", kind: "enum" },
  { key: "exposureTime", label: "Exposure Time", group: "exposure", kind: "range", unit: "100µs", requiresManualModeKey: "exposureMode" },
  { key: "exposureCompensation", label: "Exposure EV", group: "exposure", kind: "range", unit: "EV" },
  { key: "iso", label: "ISO", group: "exposure", kind: "range" },
  { key: "whiteBalanceMode", label: "White Balance", group: "color", kind: "enum" },
  { key: "colorTemperature", label: "Color Temp", group: "color", kind: "range", unit: "K", requiresManualModeKey: "whiteBalanceMode" },
  { key: "brightness", label: "Brightness", group: "color", kind: "range" },
  { key: "contrast", label: "Contrast", group: "color", kind: "range" },
  { key: "saturation", label: "Saturation", group: "color", kind: "range" },
  { key: "sharpness", label: "Sharpness", group: "color", kind: "range" },
  { key: "zoom", label: "Zoom", group: "optics", kind: "range", unit: "×" },
  { key: "pan", label: "Pan", group: "optics", kind: "range" },
  { key: "tilt", label: "Tilt", group: "optics", kind: "range" },
  { key: "torch", label: "Torch", group: "optics", kind: "boolean" },
  { key: "backgroundBlur", label: "Background Blur", group: "optics", kind: "boolean" },
  { key: "eyeGazeCorrection", label: "Eye Gaze", group: "optics", kind: "boolean" },
  { key: "faceFraming", label: "Face Framing", group: "optics", kind: "boolean" },
];

export function parseCameraCapabilities(raw: Record<string, unknown> | null): readonly ParsedCameraControl[] {
  return CAMERA_CONTROL_DESCRIPTORS.map((descriptor) => {
    const capVal = raw ? raw[descriptor.key] : undefined;
    if (descriptor.kind === "enum") {
      if (Array.isArray(capVal) && capVal.length > 0) {
        return { descriptor, supported: true, options: capVal.map(String) };
      }
      return { descriptor, supported: false };
    }
    if (descriptor.kind === "range") {
      const range = parseRangeSpec(capVal);
      if (range) return { descriptor, supported: true, range };
      return { descriptor, supported: false };
    }
    if (capVal === true || (Array.isArray(capVal) && capVal.includes(true))) {
      return { descriptor, supported: true };
    }
    return { descriptor, supported: false };
  });
}

export function extractCameraControlValues(rawSettings: Record<string, unknown> | null): CameraControlValues {
  if (!rawSettings) return {};
  const values: Record<string, unknown> = {};
  for (const desc of CAMERA_CONTROL_DESCRIPTORS) {
    const val = rawSettings[desc.key];
    if (desc.kind === "enum" && typeof val === "string") values[desc.key] = val;
    else if (desc.kind === "range" && typeof val === "number" && Number.isFinite(val)) values[desc.key] = val;
    else if (desc.kind === "boolean" && typeof val === "boolean") values[desc.key] = val;
  }
  return values as CameraControlValues;
}

export function clampRangeValue(value: number, range: RangeSpec): number {
  const clamped = Math.min(range.max, Math.max(range.min, value));
  if (range.step <= 0) return clamped;
  const steps = Math.round((clamped - range.min) / range.step);
  const snapped = range.min + steps * range.step;
  const precision = countDecimals(range.step);
  return Number(Math.min(range.max, Math.max(range.min, snapped)).toFixed(precision));
}

export function buildCameraControlConstraint(
  key: CameraControlKey,
  value: string | number | boolean,
  rawCapabilities: Record<string, unknown> | null,
): Record<string, unknown> {
  const descriptor = CAMERA_CONTROL_DESCRIPTORS.find((d) => d.key === key);
  const constraint: Record<string, unknown> = {};

  if (descriptor?.requiresManualModeKey && rawCapabilities) {
    const modes = rawCapabilities[descriptor.requiresManualModeKey];
    if (Array.isArray(modes) && modes.includes("manual")) {
      constraint[descriptor.requiresManualModeKey] = "manual";
    }
  }

  if (descriptor?.kind === "range" && typeof value === "number") {
    const range = parseRangeSpec(rawCapabilities?.[key]);
    constraint[key] = range ? clampRangeValue(value, range) : value;
  } else {
    constraint[key] = value;
  }

  return constraint;
}

export function buildResetCameraConstraints(rawCapabilities: Record<string, unknown> | null): Record<string, unknown> {
  if (!rawCapabilities) return {};
  const reset: Record<string, unknown> = {};
  for (const modeKey of ["focusMode", "exposureMode", "whiteBalanceMode"] as const) {
    const modes = rawCapabilities[modeKey];
    if (Array.isArray(modes)) {
      if (modes.includes("continuous")) reset[modeKey] = "continuous";
      else if (modes.includes("auto")) reset[modeKey] = "auto";
    }
  }
  const evRange = parseRangeSpec(rawCapabilities.exposureCompensation);
  if (evRange && evRange.min <= 0 && evRange.max >= 0) {
    reset.exposureCompensation = 0;
  }
  if (rawCapabilities.torch === true) reset.torch = false;
  return reset;
}

export function buildCameraStreamConstraints(options: {
  readonly deviceId?: string;
  readonly presetId: string;
  readonly requestPtz: boolean;
}): MediaStreamConstraints {
  const preset = VIDEO_FORMAT_PRESETS.find((p) => p.id === options.presetId);
  const video: Record<string, unknown> = {};
  if (options.deviceId) video.deviceId = { exact: options.deviceId };
  if (preset?.width) video.width = { ideal: preset.width };
  if (preset?.height) video.height = { ideal: preset.height };
  if (preset?.frameRate) video.frameRate = { ideal: preset.frameRate };
  if (options.requestPtz) {
    video.pan = true;
    video.tilt = true;
    video.zoom = true;
  }
  return {
    video: Object.keys(video).length > 0 ? (video as MediaTrackConstraints) : true,
    audio: false,
  };
}

export function buildLiveFormatConstraints(presetId: string): MediaTrackConstraints {
  const preset = VIDEO_FORMAT_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.id === "auto") return {};
  return {
    ...(preset.width ? { width: { ideal: preset.width } } : {}),
    ...(preset.height ? { height: { ideal: preset.height } } : {}),
    ...(preset.frameRate ? { frameRate: { ideal: preset.frameRate } } : {}),
  };
}

export function parsePhotoCapabilities(raw: Record<string, unknown> | null): PhotoCapabilitiesSummary | null {
  if (!raw) return null;
  const imageWidth = parseRangeSpec(raw.imageWidth);
  const imageHeight = parseRangeSpec(raw.imageHeight);
  const fillLightMode = Array.isArray(raw.fillLightMode) ? raw.fillLightMode.map(String) : undefined;
  const redEye = raw.redEyeReduction;
  const redEyeReduction = redEye === "never" || redEye === "always" || redEye === "controllable" ? redEye : undefined;

  if (!imageWidth && !imageHeight && !fillLightMode && !redEyeReduction) return null;
  return { imageWidth, imageHeight, fillLightMode, redEyeReduction };
}

export function sanitizePhotoSettings(input: PhotoSettingsInput, caps: PhotoCapabilitiesSummary | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof input.imageWidth === "number" && caps?.imageWidth) {
    out.imageWidth = clampRangeValue(input.imageWidth, caps.imageWidth);
  }
  if (typeof input.imageHeight === "number" && caps?.imageHeight) {
    out.imageHeight = clampRangeValue(input.imageHeight, caps.imageHeight);
  }
  if (input.fillLightMode && caps?.fillLightMode?.includes(input.fillLightMode)) {
    out.fillLightMode = input.fillLightMode;
  }
  if (typeof input.redEyeReduction === "boolean" && caps?.redEyeReduction === "controllable") {
    out.redEyeReduction = input.redEyeReduction;
  }
  return out;
}

function parseRangeSpec(raw: unknown): RangeSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.min !== "number" || typeof obj.max !== "number") return undefined;
  if (!Number.isFinite(obj.min) || !Number.isFinite(obj.max) || obj.max < obj.min) return undefined;
  const step = typeof obj.step === "number" && Number.isFinite(obj.step) && obj.step > 0 ? obj.step : 0.01;
  return { min: obj.min, max: obj.max, step };
}

function countDecimals(step: number): number {
  const text = String(step);
  const idx = text.indexOf(".");
  return idx === -1 ? 0 : Math.min(6, text.length - idx - 1);
}
