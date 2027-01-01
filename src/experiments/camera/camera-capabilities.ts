import type {
  FillLightMode,
  PhotoCapabilitiesLike,
  PhotoSettingsLike,
  RangeCapability,
  ResolutionPreset,
  ResolutionPresetId,
  TrackCapabilitiesMap,
  TrackControlKey,
  TrackSettingsMap,
} from "./types";

export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { id: "max", label: "Max", width: 7680, height: 4320 },
  { id: "4k", label: "4K (2160p)", width: 3840, height: 2160 },
  { id: "1440p", label: "1440p", width: 2560, height: 1440 },
  { id: "1080p", label: "1080p", width: 1920, height: 1080 },
  { id: "720p", label: "720p", width: 1280, height: 720 },
];

export type ControlGroupId = "focus" | "exposure" | "color" | "optics";
export type ControlKind = "select" | "range" | "boolean";

export interface TrackControlDescriptor {
  readonly key: TrackControlKey;
  readonly label: string;
  readonly group: ControlGroupId;
  readonly kind: ControlKind;
  readonly unit?: string;
  readonly autoManualModeKey?: "focusMode" | "exposureMode" | "whiteBalanceMode";
}

export const TRACK_CONTROL_DESCRIPTORS: readonly TrackControlDescriptor[] = [
  // Focus
  { key: "focusMode", label: "Focus Mode", group: "focus", kind: "select" },
  { key: "focusDistance", label: "Focus Distance", group: "focus", kind: "range", unit: "m", autoManualModeKey: "focusMode" },

  // Exposure & Lighting
  { key: "exposureMode", label: "Exposure Mode", group: "exposure", kind: "select" },
  { key: "exposureTime", label: "Exposure Time", group: "exposure", kind: "range", unit: "100µs", autoManualModeKey: "exposureMode" },
  { key: "exposureCompensation", label: "Exposure Comp", group: "exposure", kind: "range", unit: "EV" },
  { key: "iso", label: "ISO", group: "exposure", kind: "range" },

  // White Balance & Color
  { key: "whiteBalanceMode", label: "White Balance", group: "color", kind: "select" },
  { key: "colorTemperature", label: "Color Temp", group: "color", kind: "range", unit: "K", autoManualModeKey: "whiteBalanceMode" },
  { key: "brightness", label: "Brightness", group: "color", kind: "range" },
  { key: "contrast", label: "Contrast", group: "color", kind: "range" },
  { key: "saturation", label: "Saturation", group: "color", kind: "range" },
  { key: "sharpness", label: "Sharpness", group: "color", kind: "range" },

  // Optics, PTZ & Effects
  { key: "zoom", label: "Zoom", group: "optics", kind: "range", unit: "×" },
  { key: "pan", label: "Pan", group: "optics", kind: "range" },
  { key: "tilt", label: "Tilt", group: "optics", kind: "range" },
  { key: "torch", label: "Torch / Light", group: "optics", kind: "boolean" },
  { key: "backgroundBlur", label: "Background Blur", group: "optics", kind: "boolean" },
  { key: "eyeGazeCorrection", label: "Eye Gaze Correction", group: "optics", kind: "boolean" },
  { key: "faceFraming", label: "Face Framing", group: "optics", kind: "boolean" },
];

export const CONTROL_GROUPS: readonly { readonly id: ControlGroupId; readonly title: string }[] = [
  { id: "focus", title: "Focus" },
  { id: "exposure", title: "Exposure & Lighting" },
  { id: "color", title: "White Balance & Color" },
  { id: "optics", title: "Optics, PTZ & Effects" },
];

export interface ParsedTrackControl {
  readonly descriptor: TrackControlDescriptor;
  readonly supported: boolean;
  readonly range: RangeCapability | null;
  readonly options: readonly string[];
  readonly currentValue: string | number | boolean | undefined;
}

export interface ParsedPhotoControls {
  readonly imageWidth: { readonly supported: boolean; readonly range: RangeCapability | null; readonly currentValue: number | undefined };
  readonly imageHeight: { readonly supported: boolean; readonly range: RangeCapability | null; readonly currentValue: number | undefined };
  readonly fillLightMode: { readonly supported: boolean; readonly options: readonly FillLightMode[]; readonly currentValue: FillLightMode | undefined };
  readonly redEyeReduction: {
    readonly supported: boolean;
    readonly mode: string | null;
    readonly currentValue: boolean | undefined;
  };
}

export function getResolutionPreset(presetId: ResolutionPresetId): ResolutionPreset {
  return RESOLUTION_PRESETS.find((p) => p.id === presetId) ?? RESOLUTION_PRESETS[0];
}

export function buildVideoStreamConstraints(
  deviceId: string | null,
  presetId: ResolutionPresetId,
  requestPtz: boolean,
): MediaTrackConstraints & { panTiltZoom?: boolean } {
  const preset = getResolutionPreset(presetId);
  const constraints: MediaTrackConstraints & { panTiltZoom?: boolean } = {
    width: { ideal: preset.width },
    height: { ideal: preset.height },
  };
  if (deviceId) {
    constraints.deviceId = { exact: deviceId };
  }
  if (requestPtz) {
    constraints.panTiltZoom = true;
  }
  return constraints;
}

export function parseRangeCapability(raw: unknown): RangeCapability | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const min = typeof obj.min === "number" && Number.isFinite(obj.min) ? obj.min : null;
  const max = typeof obj.max === "number" && Number.isFinite(obj.max) ? obj.max : null;
  if (min === null || max === null || max < min) return null;
  const step = typeof obj.step === "number" && Number.isFinite(obj.step) && obj.step > 0 ? obj.step : undefined;
  return step !== undefined ? { min, max, step } : { min, max };
}

export function clampToRange(value: number, range: RangeCapability): number {
  const clamped = Math.min(range.max, Math.max(range.min, value));
  if (!range.step || range.step <= 0) return clamped;
  const steps = Math.round((clamped - range.min) / range.step);
  const snapped = range.min + steps * range.step;
  const bounded = Math.min(range.max, Math.max(range.min, snapped));
  return Number(bounded.toFixed(6));
}

export function getRangeStep(range: RangeCapability): number {
  if (range.step && range.step > 0) return range.step;
  const span = range.max - range.min;
  if (span <= 0) return 1;
  if (span <= 2) return 0.01;
  if (span <= 20) return 0.1;
  return 1;
}

export function parseTrackControls(capabilities: TrackCapabilitiesMap | null, settings: TrackSettingsMap | null): readonly ParsedTrackControl[] {
  return TRACK_CONTROL_DESCRIPTORS.map((descriptor) => {
    const rawCap = capabilities ? capabilities[descriptor.key] : undefined;
    const rawSetting = settings ? settings[descriptor.key] : undefined;

    if (descriptor.kind === "range") {
      const range = parseRangeCapability(rawCap);
      return {
        descriptor,
        supported: range !== null,
        range,
        options: [],
        currentValue: typeof rawSetting === "number" ? rawSetting : undefined,
      };
    }

    if (descriptor.kind === "select") {
      const options = Array.isArray(rawCap) ? rawCap.filter((v): v is string => typeof v === "string") : [];
      return {
        descriptor,
        supported: options.length > 0,
        range: null,
        options,
        currentValue: typeof rawSetting === "string" ? rawSetting : undefined,
      };
    }

    // boolean controls: torch is boolean `true`, while backgroundBlur/eyeGazeCorrection/faceFraming are boolean[]
    const supported = rawCap === true || (Array.isArray(rawCap) && rawCap.some((v) => typeof v === "boolean") && rawCap.length > 0);
    return {
      descriptor,
      supported,
      range: null,
      options: [],
      currentValue: typeof rawSetting === "boolean" ? rawSetting : undefined,
    };
  });
}

export function parsePhotoControls(
  capabilities: PhotoCapabilitiesLike | null,
  desiredSettings: PhotoSettingsLike,
  liveSettings: PhotoSettingsLike | null,
): ParsedPhotoControls {
  const widthRange = parseRangeCapability(capabilities?.imageWidth);
  const heightRange = parseRangeCapability(capabilities?.imageHeight);
  const fillLightOptions = Array.isArray(capabilities?.fillLightMode)
    ? capabilities.fillLightMode.filter((v): v is FillLightMode => v === "auto" || v === "off" || v === "flash")
    : [];
  const redEyeMode = typeof capabilities?.redEyeReduction === "string" ? capabilities.redEyeReduction : null;

  return {
    imageWidth: {
      supported: widthRange !== null,
      range: widthRange,
      currentValue: desiredSettings.imageWidth ?? liveSettings?.imageWidth,
    },
    imageHeight: {
      supported: heightRange !== null,
      range: heightRange,
      currentValue: desiredSettings.imageHeight ?? liveSettings?.imageHeight,
    },
    fillLightMode: {
      supported: fillLightOptions.length > 0,
      options: fillLightOptions,
      currentValue: desiredSettings.fillLightMode ?? liveSettings?.fillLightMode,
    },
    redEyeReduction: {
      supported: redEyeMode === "controllable",
      mode: redEyeMode,
      currentValue: desiredSettings.redEyeReduction ?? liveSettings?.redEyeReduction,
    },
  };
}

export function formatMaxPhotoResolution(photoCapabilities: PhotoCapabilitiesLike | null): string {
  const w = parseRangeCapability(photoCapabilities?.imageWidth);
  const h = parseRangeCapability(photoCapabilities?.imageHeight);
  if (!w || !h) return "Photo API: N/A";
  return `Photo max: ${Math.round(w.max)} × ${Math.round(h.max)}`;
}

/**
 * Builds an `applyConstraints` payload for a single track control change.
 * Automatically switches `focusMode` / `exposureMode` / `whiteBalanceMode` to `"manual"`
 * if supported by `capabilities` when the corresponding manual slider is adjusted.
 */
export function buildTrackControlConstraint(
  key: TrackControlKey,
  value: string | number | boolean,
  capabilities: TrackCapabilitiesMap | null,
): MediaTrackConstraints {
  const descriptor = TRACK_CONTROL_DESCRIPTORS.find((d) => d.key === key);
  const advancedEntry: Record<string, unknown> = {};

  if (descriptor?.autoManualModeKey && capabilities) {
    const modeCap = capabilities[descriptor.autoManualModeKey];
    if (Array.isArray(modeCap) && modeCap.includes("manual")) {
      advancedEntry[descriptor.autoManualModeKey] = "manual";
    }
  }

  let finalValue: string | number | boolean = value;
  if (typeof value === "number" && capabilities) {
    const range = parseRangeCapability(capabilities[key]);
    if (range) {
      finalValue = clampToRange(value, range);
    }
  }

  advancedEntry[key] = finalValue;
  return { advanced: [advancedEntry as MediaTrackConstraintSet] };
}

/**
 * Builds an `applyConstraints` payload to reset camera hardware controls back to Auto/default values.
 */
export function buildResetToAutoConstraints(capabilities: TrackCapabilitiesMap | null): MediaTrackConstraints {
  if (!capabilities) return {};
  const advancedEntry: Record<string, unknown> = {};

  for (const modeKey of ["focusMode", "exposureMode", "whiteBalanceMode"] as const) {
    const modes = capabilities[modeKey];
    if (Array.isArray(modes)) {
      if (modes.includes("continuous")) {
        advancedEntry[modeKey] = "continuous";
      } else if (modes.includes("auto")) {
        advancedEntry[modeKey] = "auto";
      }
    }
  }

  const expCompRange = parseRangeCapability(capabilities.exposureCompensation);
  if (expCompRange && expCompRange.min <= 0 && expCompRange.max >= 0) {
    advancedEntry.exposureCompensation = clampToRange(0, expCompRange);
  }

  const zoomRange = parseRangeCapability(capabilities.zoom);
  if (zoomRange) {
    advancedEntry.zoom = clampToRange(zoomRange.min <= 1 && zoomRange.max >= 1 ? 1 : zoomRange.min, zoomRange);
  }

  for (const ptzKey of ["pan", "tilt"] as const) {
    const range = parseRangeCapability(capabilities[ptzKey]);
    if (range && range.min <= 0 && range.max >= 0) {
      advancedEntry[ptzKey] = clampToRange(0, range);
    }
  }

  if (capabilities.torch === true) {
    advancedEntry.torch = false;
  }

  for (const effectKey of ["backgroundBlur", "eyeGazeCorrection", "faceFraming"] as const) {
    const cap = capabilities[effectKey];
    if (Array.isArray(cap) && cap.includes(false)) {
      advancedEntry[effectKey] = false;
    }
  }

  return Object.keys(advancedEntry).length > 0 ? { advanced: [advancedEntry as MediaTrackConstraintSet] } : {};
}

export function buildEffectivePhotoSettings(desired: PhotoSettingsLike, capabilities: PhotoCapabilitiesLike | null): PhotoSettingsLike {
  if (!capabilities) return {};
  const out: Record<string, unknown> = {};

  const widthRange = parseRangeCapability(capabilities.imageWidth);
  if (widthRange && typeof desired.imageWidth === "number") {
    out.imageWidth = clampToRange(desired.imageWidth, widthRange);
  }

  const heightRange = parseRangeCapability(capabilities.imageHeight);
  if (heightRange && typeof desired.imageHeight === "number") {
    out.imageHeight = clampToRange(desired.imageHeight, heightRange);
  }

  if (desired.fillLightMode && Array.isArray(capabilities.fillLightMode) && capabilities.fillLightMode.includes(desired.fillLightMode)) {
    out.fillLightMode = desired.fillLightMode;
  }

  if (capabilities.redEyeReduction === "controllable" && typeof desired.redEyeReduction === "boolean") {
    out.redEyeReduction = desired.redEyeReduction;
  }

  return out as PhotoSettingsLike;
}
