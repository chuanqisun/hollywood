import type { CameraControlValues, DimensionPreset, PhotoCapabilitiesSummary, PhotoSettingsInput, RangeSpec } from "../../../shared/media-types";
import type { CameraControlKey } from "../types";

export interface CameraControlDescriptor {
  readonly key: CameraControlKey;
  readonly label: string;
  readonly tooltip?: string;
  readonly group: "focus" | "exposure" | "color" | "optics";
  readonly kind: "enum" | "range" | "boolean";
  readonly unit?: string;
  readonly unitTooltip?: string;
  readonly requiresManualModeKey?: "focusMode" | "exposureMode" | "whiteBalanceMode";
}

export interface ParsedCameraControl {
  readonly descriptor: CameraControlDescriptor;
  readonly supported: boolean;
  readonly options?: readonly string[];
  readonly range?: RangeSpec;
}

export interface CameraDimensionRanges {
  readonly width?: RangeSpec;
  readonly height?: RangeSpec;
  readonly frameRate?: RangeSpec;
}

export const STANDARD_CAMERA_DIMENSIONS: readonly DimensionPreset[] = [
  { id: "3840x2160", label: "3840×2160 (4K)", width: 3840, height: 2160 },
  { id: "2560x1440", label: "2560×1440 (1440p)", width: 2560, height: 1440 },
  { id: "1920x1080", label: "1920×1080 (1080p)", width: 1920, height: 1080 },
  { id: "1280x720", label: "1280×720 (720p)", width: 1280, height: 720 },
  { id: "960x540", label: "960×540 (540p)", width: 960, height: 540 },
  { id: "800x600", label: "800×600 (4:3)", width: 800, height: 600 },
  { id: "640x480", label: "640×480 (480p)", width: 640, height: 480 },
  { id: "640x360", label: "640×360 (360p)", width: 640, height: 360 },
];

export const STANDARD_CAMERA_FPS: readonly number[] = [60, 30, 24, 15];

export const CAMERA_CONTROL_DESCRIPTORS: readonly CameraControlDescriptor[] = [
  { key: "focusMode", label: "Focus Mode", group: "focus", kind: "enum" },
  { key: "focusDistance", label: "Focus Distance", group: "focus", kind: "range", unit: "m", unitTooltip: "Meters", requiresManualModeKey: "focusMode" },
  { key: "exposureMode", label: "Exposure Mode", group: "exposure", kind: "enum" },
  {
    key: "exposureTime",
    label: "Exposure Time",
    group: "exposure",
    kind: "range",
    unit: "100µs",
    unitTooltip: "100-microsecond units (100 = 1/100s)",
    requiresManualModeKey: "exposureMode",
  },
  {
    key: "exposureCompensation",
    label: "Exposure Bias",
    tooltip: "Brightness offset in exposure stops",
    group: "exposure",
    kind: "range",
    unit: "EV",
    unitTooltip: "Exposure stops",
  },
  { key: "iso", label: "ISO", tooltip: "Sensor light sensitivity", group: "exposure", kind: "range" },
  { key: "whiteBalanceMode", label: "White Balance", group: "color", kind: "enum" },
  {
    key: "colorTemperature",
    label: "Color Temp",
    group: "color",
    kind: "range",
    unit: "K",
    unitTooltip: "Kelvin",
    requiresManualModeKey: "whiteBalanceMode",
  },
  { key: "brightness", label: "Brightness", group: "color", kind: "range" },
  { key: "contrast", label: "Contrast", group: "color", kind: "range" },
  { key: "saturation", label: "Saturation", group: "color", kind: "range" },
  { key: "sharpness", label: "Sharpness", group: "color", kind: "range" },
  { key: "zoom", label: "Zoom", group: "optics", kind: "range", unit: "×" },
  { key: "pan", label: "Pan", group: "optics", kind: "range" },
  { key: "tilt", label: "Tilt", group: "optics", kind: "range" },
  { key: "torch", label: "Light", tooltip: "Continuous camera LED light", group: "optics", kind: "boolean" },
  { key: "backgroundBlur", label: "Background Blur", group: "optics", kind: "boolean" },
  { key: "eyeGazeCorrection", label: "Eye Gaze", group: "optics", kind: "boolean" },
  { key: "faceFraming", label: "Face Framing", group: "optics", kind: "boolean" },
];

export function parseCameraDimensionRanges(raw: Record<string, unknown> | null): CameraDimensionRanges {
  if (!raw) return {};
  return { width: parseRangeSpec(raw.width), height: parseRangeSpec(raw.height), frameRate: parseRangeSpec(raw.frameRate) };
}

export function getSupportedCameraDimensions(raw: Record<string, unknown> | null): readonly DimensionPreset[] {
  const ranges = parseCameraDimensionRanges(raw);
  if (!ranges.width || !ranges.height) return STANDARD_CAMERA_DIMENSIONS;

  const filtered = STANDARD_CAMERA_DIMENSIONS.filter(
    (p) => p.width >= ranges.width!.min && p.width <= ranges.width!.max && p.height >= ranges.height!.min && p.height <= ranges.height!.max,
  );
  const maxW = Math.round(ranges.width.max);
  const maxH = Math.round(ranges.height.max);
  if (!filtered.some((p) => p.width === maxW && p.height === maxH) && maxW >= 160 && maxH >= 120) {
    return [{ id: `${maxW}x${maxH}`, label: `${maxW}×${maxH} (Max)`, width: maxW, height: maxH }, ...filtered];
  }
  return filtered.length > 0 ? filtered : STANDARD_CAMERA_DIMENSIONS;
}

export function getSupportedCameraFps(raw: Record<string, unknown> | null): readonly number[] {
  const ranges = parseCameraDimensionRanges(raw);
  if (!ranges.frameRate) return STANDARD_CAMERA_FPS;
  const filtered = STANDARD_CAMERA_FPS.filter((fps) => fps >= ranges.frameRate!.min && fps <= Math.ceil(ranges.frameRate!.max));
  return filtered.length > 0 ? filtered : STANDARD_CAMERA_FPS;
}

export function buildCameraDimensionConstraints(options: {
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  readonly exact?: boolean;
}): MediaTrackConstraints {
  const out: MediaTrackConstraints = {};
  if (typeof options.width === "number" && options.width > 0) {
    out.width = options.exact ? { exact: Math.round(options.width) } : { ideal: Math.round(options.width) };
  }
  if (typeof options.height === "number" && options.height > 0) {
    out.height = options.exact ? { exact: Math.round(options.height) } : { ideal: Math.round(options.height) };
  }
  if (typeof options.frameRate === "number" && options.frameRate > 0) {
    out.frameRate = { ideal: Math.round(options.frameRate) };
  }
  return out;
}

export function doesTrackMatchDimensions(settings: Record<string, unknown> | null, targetWidth?: number, targetHeight?: number): boolean {
  if (!settings) return false;
  if (targetWidth && settings.width !== targetWidth) return false;
  if (targetHeight && settings.height !== targetHeight) return false;
  return true;
}

export function buildCameraStreamConstraints(options: {
  readonly deviceId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  readonly exactDimensions?: boolean;
  readonly requestPtz: boolean;
}): MediaStreamConstraints {
  const video: Record<string, unknown> = {
    ...buildCameraDimensionConstraints({
      width: options.width,
      height: options.height,
      frameRate: options.frameRate,
      exact: options.exactDimensions,
    }),
  };
  if (options.deviceId) video.deviceId = { exact: options.deviceId };
  if (options.requestPtz) {
    video.pan = true;
    video.tilt = true;
    video.zoom = true;
  }
  return { video: Object.keys(video).length > 0 ? (video as MediaTrackConstraints) : true, audio: false };
}

export function parseCameraCapabilities(raw: Record<string, unknown> | null): readonly ParsedCameraControl[] {
  return CAMERA_CONTROL_DESCRIPTORS.map((descriptor) => {
    const capVal = raw ? raw[descriptor.key] : undefined;
    if (descriptor.kind === "enum") {
      return Array.isArray(capVal) && capVal.length > 0 ? { descriptor, supported: true, options: capVal.map(String) } : { descriptor, supported: false };
    }
    if (descriptor.kind === "range") {
      const range = parseRangeSpec(capVal);
      return range ? { descriptor, supported: true, range } : { descriptor, supported: false };
    }
    return capVal === true || (Array.isArray(capVal) && capVal.includes(true)) ? { descriptor, supported: true } : { descriptor, supported: false };
  });
}

export function formatCameraModeLabel(mode: string, allOptions?: readonly string[]): string {
  if (mode === "continuous") return allOptions?.includes("auto") ? "Auto (Continuous)" : "Auto";
  if (mode === "auto") return "Auto";
  if (mode === "manual") return "Manual";
  if (mode === "single-shot") return "Single-shot";
  if (mode === "none") return "Off";
  return mode;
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
  return Number(Math.min(range.max, Math.max(range.min, snapped)).toFixed(countDecimals(range.step)));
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

export function buildSavedControlsConstraintBatch(
  savedControls: CameraControlValues,
  rawCapabilities: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!rawCapabilities) return {};
  const supported = new Map(parseCameraCapabilities(rawCapabilities).map((p) => [p.descriptor.key, p]));
  const batch: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(savedControls)) {
    const key = k as CameraControlKey;
    if (key === "torch" || v === undefined) continue;
    const cap = supported.get(key);
    if (!cap?.supported) continue;
    if (cap.descriptor.kind === "enum" && (!cap.options || !cap.options.includes(String(v)))) continue;
    Object.assign(batch, buildCameraControlConstraint(key, v as string | number | boolean, rawCapabilities));
  }
  return batch;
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
  if (evRange && evRange.min <= 0 && evRange.max >= 0) reset.exposureCompensation = 0;
  if (rawCapabilities.torch === true) reset.torch = false;
  return reset;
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

export function resolveAutoPhotoEngineOrder(settings: PhotoSettingsInput): readonly ("takePhoto" | "grabFrame" | "canvas")[] {
  const needsStillHardware = Boolean(
    settings.fillLightMode ||
    typeof settings.redEyeReduction === "boolean" ||
    typeof settings.imageWidth === "number" ||
    typeof settings.imageHeight === "number",
  );
  return needsStillHardware ? ["takePhoto", "grabFrame", "canvas"] : ["grabFrame", "canvas", "takePhoto"];
}

export function sanitizePhotoSettings(input: PhotoSettingsInput, caps: PhotoCapabilitiesSummary | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof input.imageWidth === "number" && caps?.imageWidth) out.imageWidth = clampRangeValue(input.imageWidth, caps.imageWidth);
  if (typeof input.imageHeight === "number" && caps?.imageHeight) out.imageHeight = clampRangeValue(input.imageHeight, caps.imageHeight);
  if (input.fillLightMode && caps?.fillLightMode?.includes(input.fillLightMode)) out.fillLightMode = input.fillLightMode;
  if (typeof input.redEyeReduction === "boolean" && caps?.redEyeReduction === "controllable") out.redEyeReduction = input.redEyeReduction;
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
