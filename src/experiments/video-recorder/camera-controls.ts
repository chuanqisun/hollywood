import {
  RESOLUTION_PRESETS,
  type ExtendedMediaTrackCapabilities,
  type ExtendedMediaTrackConstraintSet,
  type ExtendedMediaTrackConstraints,
  type ExtendedMediaTrackSettings,
  type FpsPreset,
  type MediaTrackNumericRange,
  type ResolutionPresetId,
} from "./camera-types";

export type HardwareControlGroupId = "focus" | "exposure" | "white-balance" | "optics-ptz";

export type HardwareControlKey =
  | "focusMode"
  | "focusDistance"
  | "exposureMode"
  | "exposureTime"
  | "exposureCompensation"
  | "iso"
  | "whiteBalanceMode"
  | "colorTemperature"
  | "brightness"
  | "contrast"
  | "saturation"
  | "sharpness"
  | "zoom"
  | "pan"
  | "tilt"
  | "torch"
  | "backgroundBlur"
  | "eyeGazeCorrection"
  | "faceFraming";

export type HardwareControlKind = "enum" | "range" | "boolean";

export type HardwareControlValue = string | number | boolean;

export interface HardwareControlDefinition {
  readonly key: HardwareControlKey;
  readonly group: HardwareControlGroupId;
  readonly label: string;
  readonly kind: HardwareControlKind;
  readonly unit?: string;
  readonly autoManualSwitch?: {
    readonly modeKey: "focusMode" | "exposureMode" | "whiteBalanceMode";
    readonly modeValue: "manual";
  };
}

export interface HardwareControlGroupDefinition {
  readonly id: HardwareControlGroupId;
  readonly title: string;
}

export interface ParsedEnumControl {
  readonly definition: HardwareControlDefinition;
  readonly kind: "enum";
  readonly supported: boolean;
  readonly options: readonly string[];
  readonly current: string | undefined;
}

export interface ParsedRangeControl {
  readonly definition: HardwareControlDefinition;
  readonly kind: "range";
  readonly supported: boolean;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly current: number | undefined;
}

export interface ParsedBooleanControl {
  readonly definition: HardwareControlDefinition;
  readonly kind: "boolean";
  readonly supported: boolean;
  readonly current: boolean;
}

export type ParsedHardwareControl = ParsedEnumControl | ParsedRangeControl | ParsedBooleanControl;

export interface ParsedControlGroup {
  readonly id: HardwareControlGroupId;
  readonly title: string;
  readonly supportedCount: number;
  readonly totalCount: number;
  readonly controls: readonly ParsedHardwareControl[];
}

export interface CaptureConstraintOptions {
  readonly deviceId?: string;
  readonly resolutionPreset: ResolutionPresetId;
  readonly fpsPreset: FpsPreset;
  readonly requestPtz: boolean;
  readonly includeAudio: boolean;
}

export const HARDWARE_CONTROL_GROUPS: readonly HardwareControlGroupDefinition[] = [
  { id: "focus", title: "Focus" },
  { id: "exposure", title: "Exposure & Lighting" },
  { id: "white-balance", title: "White Balance & Color" },
  { id: "optics-ptz", title: "Optics, PTZ & Effects" },
];

export const HARDWARE_CONTROLS: readonly HardwareControlDefinition[] = [
  // Focus
  { key: "focusMode", group: "focus", label: "Focus Mode", kind: "enum" },
  {
    key: "focusDistance",
    group: "focus",
    label: "Focus Distance",
    kind: "range",
    unit: "m",
    autoManualSwitch: { modeKey: "focusMode", modeValue: "manual" },
  },

  // Exposure & Lighting
  { key: "exposureMode", group: "exposure", label: "Exposure Mode", kind: "enum" },
  {
    key: "exposureTime",
    group: "exposure",
    label: "Exposure Time",
    kind: "range",
    autoManualSwitch: { modeKey: "exposureMode", modeValue: "manual" },
  },
  { key: "exposureCompensation", group: "exposure", label: "Exposure Comp.", kind: "range", unit: "EV" },
  { key: "iso", group: "exposure", label: "ISO", kind: "range" },

  // White Balance & Color
  { key: "whiteBalanceMode", group: "white-balance", label: "White Balance", kind: "enum" },
  {
    key: "colorTemperature",
    group: "white-balance",
    label: "Color Temp.",
    kind: "range",
    unit: "K",
    autoManualSwitch: { modeKey: "whiteBalanceMode", modeValue: "manual" },
  },
  { key: "brightness", group: "white-balance", label: "Brightness", kind: "range" },
  { key: "contrast", group: "white-balance", label: "Contrast", kind: "range" },
  { key: "saturation", group: "white-balance", label: "Saturation", kind: "range" },
  { key: "sharpness", group: "white-balance", label: "Sharpness", kind: "range" },

  // Optics, PTZ & Effects
  { key: "zoom", group: "optics-ptz", label: "Zoom", kind: "range", unit: "×" },
  { key: "pan", group: "optics-ptz", label: "Pan", kind: "range", unit: "″" },
  { key: "tilt", group: "optics-ptz", label: "Tilt", kind: "range", unit: "″" },
  { key: "torch", group: "optics-ptz", label: "Torch", kind: "boolean" },
  { key: "backgroundBlur", group: "optics-ptz", label: "Background Blur", kind: "boolean" },
  { key: "eyeGazeCorrection", group: "optics-ptz", label: "Eye Gaze Correction", kind: "boolean" },
  { key: "faceFraming", group: "optics-ptz", label: "Face Framing", kind: "boolean" },
];

const CONTROL_MAP = new Map<HardwareControlKey, HardwareControlDefinition>(HARDWARE_CONTROLS.map((def) => [def.key, def]));

export function parseCameraCapabilities(capabilities: ExtendedMediaTrackCapabilities, settings: ExtendedMediaTrackSettings): readonly ParsedControlGroup[] {
  return HARDWARE_CONTROL_GROUPS.map((group) => {
    const controls = HARDWARE_CONTROLS.filter((def) => def.group === group.id).map((def) => parseSingleControl(def, capabilities, settings));
    return {
      id: group.id,
      title: group.title,
      supportedCount: controls.filter((c) => c.supported).length,
      totalCount: controls.length,
      controls,
    };
  });
}

export function clampNumericValue(value: number, min: number, max: number, step?: number): number {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  if (step === undefined || !Number.isFinite(step) || step <= 0) {
    return clamped;
  }
  const steps = Math.round((clamped - min) / step);
  const snapped = min + steps * step;
  const bounded = Math.min(max, Math.max(min, snapped));
  return roundToStepPrecision(bounded, step);
}

export function buildAdvancedControlConstraints(
  key: HardwareControlKey,
  rawValue: HardwareControlValue,
  capabilities: ExtendedMediaTrackCapabilities,
  currentSettings: ExtendedMediaTrackSettings,
): ExtendedMediaTrackConstraints {
  const def = CONTROL_MAP.get(key);
  const constraintSet: ExtendedMediaTrackConstraintSet = {};

  if (!def) {
    return { advanced: [constraintSet] };
  }

  if (def.kind === "range" && typeof rawValue === "number") {
    const capRange = capabilities[key] as MediaTrackNumericRange | undefined;
    const min = capRange?.min;
    const max = capRange?.max;
    const step = capRange?.step;
    const value =
      typeof min === "number" && typeof max === "number" && Number.isFinite(min) && Number.isFinite(max)
        ? clampNumericValue(rawValue, min, max, step)
        : rawValue;

    if (def.autoManualSwitch) {
      const { modeKey, modeValue } = def.autoManualSwitch;
      const supportedModes = capabilities[modeKey];
      const currentMode = currentSettings[modeKey];
      if (Array.isArray(supportedModes) && supportedModes.includes(modeValue) && currentMode !== modeValue) {
        constraintSet[modeKey] = modeValue;
      }
    }

    (constraintSet as Record<string, unknown>)[key] = value;
  } else if (def.kind === "enum" && typeof rawValue === "string") {
    (constraintSet as Record<string, unknown>)[key] = rawValue;
  } else if (def.kind === "boolean" && typeof rawValue === "boolean") {
    (constraintSet as Record<string, unknown>)[key] = rawValue;
  }

  return { advanced: [constraintSet] };
}

export function buildResetHardwareConstraints(capabilities: ExtendedMediaTrackCapabilities): ExtendedMediaTrackConstraints {
  const resetSet: ExtendedMediaTrackConstraintSet = {};

  for (const modeKey of ["focusMode", "exposureMode", "whiteBalanceMode"] as const) {
    const modes = capabilities[modeKey];
    if (Array.isArray(modes) && modes.includes("continuous")) {
      resetSet[modeKey] = "continuous";
    }
  }

  const expComp = capabilities.exposureCompensation;
  if (isValidRange(expComp)) {
    resetSet.exposureCompensation = clampNumericValue(0, expComp.min, expComp.max, expComp.step);
  }

  const zoom = capabilities.zoom;
  if (isValidRange(zoom)) {
    const defaultZoom = zoom.min <= 1 && zoom.max >= 1 ? 1 : zoom.min;
    resetSet.zoom = clampNumericValue(defaultZoom, zoom.min, zoom.max, zoom.step);
  }

  for (const ptKey of ["pan", "tilt"] as const) {
    const range = capabilities[ptKey];
    if (isValidRange(range) && range.min <= 0 && range.max >= 0) {
      resetSet[ptKey] = clampNumericValue(0, range.min, range.max, range.step);
    }
  }

  for (const boolKey of ["torch", "backgroundBlur", "eyeGazeCorrection", "faceFraming"] as const) {
    if (isBooleanCapabilitySupported(capabilities[boolKey])) {
      resetSet[boolKey] = false;
    }
  }

  return { advanced: [resetSet] };
}

export function buildCaptureConstraints(options: CaptureConstraintOptions): MediaStreamConstraints {
  const video: ExtendedMediaTrackConstraints = {};

  if (options.deviceId) {
    video.deviceId = { exact: options.deviceId };
  }

  const preset = RESOLUTION_PRESETS.find((p) => p.id === options.resolutionPreset);
  if (preset?.width && preset.height) {
    video.width = { ideal: preset.width };
    video.height = { ideal: preset.height };
  }

  if (options.fpsPreset !== "auto") {
    video.frameRate = { ideal: options.fpsPreset };
  }

  if (options.requestPtz) {
    video.pan = true;
    video.tilt = true;
    video.zoom = true;
  }

  return {
    video,
    audio: options.includeAudio,
  };
}

export function buildTrackFormatConstraints(resolutionPreset: ResolutionPresetId, fpsPreset: FpsPreset): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {};
  const preset = RESOLUTION_PRESETS.find((p) => p.id === resolutionPreset);

  if (preset?.width && preset.height) {
    constraints.width = { ideal: preset.width };
    constraints.height = { ideal: preset.height };
  }

  if (fpsPreset !== "auto") {
    constraints.frameRate = { ideal: fpsPreset };
  }

  return constraints;
}

export function formatControlNumericValue(value: number | undefined, step: number, unit?: string): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const decimals = countStepDecimals(step);
  const formatted = decimals > 0 ? value.toFixed(Math.min(decimals, 3)) : String(Math.round(value));
  return unit ? `${formatted} ${unit}` : formatted;
}

function parseSingleControl(
  definition: HardwareControlDefinition,
  capabilities: ExtendedMediaTrackCapabilities,
  settings: ExtendedMediaTrackSettings,
): ParsedHardwareControl {
  const rawCap = (capabilities as Record<string, unknown>)[definition.key];
  const rawSetting = (settings as Record<string, unknown>)[definition.key];

  if (definition.kind === "enum") {
    const options = Array.isArray(rawCap) ? rawCap.filter((v): v is string => typeof v === "string") : [];
    return {
      definition,
      kind: "enum",
      supported: options.length > 0,
      options,
      current: typeof rawSetting === "string" ? rawSetting : undefined,
    };
  }

  if (definition.kind === "range") {
    const range = rawCap as MediaTrackNumericRange | undefined;
    if (isValidRange(range)) {
      const span = range.max - range.min;
      const step = typeof range.step === "number" && Number.isFinite(range.step) && range.step > 0 ? range.step : span > 10 ? 1 : span / 100 || 0.1;
      return {
        definition,
        kind: "range",
        supported: true,
        min: range.min,
        max: range.max,
        step,
        current: typeof rawSetting === "number" && Number.isFinite(rawSetting) ? rawSetting : range.min,
      };
    }

    return {
      definition,
      kind: "range",
      supported: false,
      min: 0,
      max: 0,
      step: 1,
      current: undefined,
    };
  }

  return {
    definition,
    kind: "boolean",
    supported: isBooleanCapabilitySupported(rawCap),
    current: Boolean(rawSetting),
  };
}

function isValidRange(range: MediaTrackNumericRange | undefined): range is { readonly min: number; readonly max: number; readonly step?: number } {
  return (
    range !== undefined &&
    typeof range === "object" &&
    typeof range.min === "number" &&
    typeof range.max === "number" &&
    Number.isFinite(range.min) &&
    Number.isFinite(range.max) &&
    range.max > range.min
  );
}

function isBooleanCapabilitySupported(rawCap: unknown): boolean {
  if (typeof rawCap === "boolean") return rawCap;
  if (Array.isArray(rawCap)) {
    return rawCap.includes(true);
  }
  return false;
}

function countStepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0 || Number.isInteger(step)) return 0;
  const text = step.toString();
  if (text.includes("e-")) {
    const [, exp] = text.split("e-");
    return Number(exp) || 0;
  }
  const dotIdx = text.indexOf(".");
  return dotIdx === -1 ? 0 : text.length - dotIdx - 1;
}

function roundToStepPrecision(value: number, step: number): number {
  const decimals = Math.min(countStepDecimals(step) + 1, 6);
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
