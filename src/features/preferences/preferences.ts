import type { EnvironmentCapabilities } from "../../shared/capabilities";
import type {
  AudioRecordEngine,
  CameraControlValues,
  MicDspSettings,
  PhotoCaptureEngine,
  PhotoFormat,
  PhotoSettingsInput,
  SourceKind,
  TransformRecordMode,
  VideoContentHint,
  VideoTransform,
} from "../../shared/media-types";

export interface DisplayAudioPrefs {
  readonly restrictOwnAudio: boolean;
  readonly suppressLocalAudioPlayback: boolean;
}

export interface AppPreferences {
  readonly allowMultipleExpanded: boolean;
  readonly displayAudio: DisplayAudioPrefs;
}

export interface CameraTypePrefs {
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  readonly requestPtz: boolean;
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly pausePreviewOnRec: boolean;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly photoFormat: PhotoFormat;
  readonly photoApplyTransform: boolean;
  readonly photoEngine: PhotoCaptureEngine;
}

export interface CameraDeviceOverride extends Partial<CameraTypePrefs> {
  readonly customLabel?: string;
  readonly controls?: CameraControlValues;
  readonly photoSettings?: PhotoSettingsInput;
}

export interface ResolvedCameraPrefs extends CameraTypePrefs {
  readonly customLabel?: string;
  readonly controls: CameraControlValues;
  readonly photoSettings: PhotoSettingsInput;
  readonly hasDeviceOverride: boolean;
}

export interface ScreenTypePrefs {
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly pausePreviewOnRec: boolean;
  readonly contentHint: VideoContentHint;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly photoFormat: PhotoFormat;
}

export interface SystemAudioTypePrefs {
  readonly audioEngine: AudioRecordEngine;
  readonly audioMimeType: string;
  readonly audioBitsPerSecond: number;
  readonly gain: number;
  readonly recordProcessedGain: boolean;
  readonly monitorSinkId: string;
}

export interface MicTypePrefs extends SystemAudioTypePrefs {
  readonly dsp: MicDspSettings;
}

export interface MicDeviceOverride extends Partial<Omit<MicTypePrefs, "dsp">> {
  readonly dsp?: Partial<MicDspSettings>;
  readonly customLabel?: string;
}

export interface ResolvedMicPrefs extends MicTypePrefs {
  readonly customLabel?: string;
  readonly hasDeviceOverride: boolean;
}

export interface SourceTypePrefsMap {
  readonly camera: CameraTypePrefs;
  readonly screen: ScreenTypePrefs;
  readonly mic: MicTypePrefs;
  readonly "system-audio": SystemAudioTypePrefs;
}

export interface FactoryDefaults {
  readonly app: AppPreferences;
  readonly types: SourceTypePrefsMap;
}

const IDENTITY_TX: VideoTransform = { flipH: false, flipV: false, rotation: 0 };

const DEFAULT_MIC_DSP: MicDspSettings = {
  echoCancellation: "true",
  noiseSuppression: true,
  autoGainControl: true,
  voiceIsolation: false,
  channelCount: "auto",
  sampleRate: "auto",
};

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  allowMultipleExpanded: false,
  displayAudio: { restrictOwnAudio: true, suppressLocalAudioPlayback: false },
};

export function createFactoryDefaults(caps: EnvironmentCapabilities): FactoryDefaults {
  const videoMimeType = caps.videoMimeTypes[0] ?? "";
  const audioMimeType = caps.audioMimeTypes[0] ?? "";
  const baseAudio: SystemAudioTypePrefs = {
    audioEngine: "wav-16",
    audioMimeType,
    audioBitsPerSecond: 192_000,
    gain: 1,
    recordProcessedGain: false,
    monitorSinkId: "",
  };

  return {
    app: DEFAULT_APP_PREFERENCES,
    types: {
      camera: {
        width: 1920,
        height: 1080,
        frameRate: null,
        requestPtz: false,
        videoMimeType,
        videoBitsPerSecond: 12_000_000,
        pausePreviewOnRec: false,
        transform: IDENTITY_TX,
        transformMode: "raw",
        photoFormat: "image/jpeg",
        photoApplyTransform: true,
        photoEngine: "auto",
      },
      screen: {
        videoMimeType,
        videoBitsPerSecond: 12_000_000,
        pausePreviewOnRec: false,
        contentHint: "",
        transform: IDENTITY_TX,
        transformMode: "raw",
        photoFormat: "image/png",
      },
      mic: { ...baseAudio, dsp: DEFAULT_MIC_DSP },
      "system-audio": baseAudio,
    },
  };
}

export function sanitizePersistedCameraControls(controls: CameraControlValues | undefined): CameraControlValues {
  if (!controls) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(controls)) {
    if (k !== "torch" && v !== undefined) out[k] = v;
  }
  return out as CameraControlValues;
}

export function resolveSupportedMime(preferred: string | undefined, supported: readonly string[], fallback: string): string {
  if (!preferred) return fallback;
  return supported.length === 0 || supported.includes(preferred) ? preferred : fallback;
}

export function resolveAppPreferences(override: Partial<AppPreferences> | undefined): AppPreferences {
  if (!override) return DEFAULT_APP_PREFERENCES;
  return {
    allowMultipleExpanded: override.allowMultipleExpanded ?? DEFAULT_APP_PREFERENCES.allowMultipleExpanded,
    displayAudio: { ...DEFAULT_APP_PREFERENCES.displayAudio, ...override.displayAudio },
  };
}

export function resolveTypePrefs<K extends SourceKind>(
  kind: K,
  factory: FactoryDefaults,
  override: Partial<SourceTypePrefsMap[K]> | undefined,
  caps: EnvironmentCapabilities,
): SourceTypePrefsMap[K] {
  const base = factory.types[kind];
  if (!override) return base;

  const merged = { ...base, ...override } as Record<string, unknown>;
  if ("videoMimeType" in base) {
    merged.videoMimeType = resolveSupportedMime(merged.videoMimeType as string, caps.videoMimeTypes, (base as CameraTypePrefs).videoMimeType);
    merged.transform = { ...(base as CameraTypePrefs).transform, ...((override as Partial<CameraTypePrefs>).transform ?? {}) };
  }
  if ("audioMimeType" in base) {
    merged.audioMimeType = resolveSupportedMime(merged.audioMimeType as string, caps.audioMimeTypes, (base as SystemAudioTypePrefs).audioMimeType);
  }
  if (kind === "mic") {
    merged.dsp = { ...(base as MicTypePrefs).dsp, ...((override as Partial<MicTypePrefs>).dsp ?? {}) };
  }
  return merged as unknown as SourceTypePrefsMap[K];
}

export function resolveCameraDevicePrefs(
  typePrefs: CameraTypePrefs,
  override: CameraDeviceOverride | undefined,
  caps: EnvironmentCapabilities,
): ResolvedCameraPrefs {
  const sparse = override ? computeCameraDeviceDiff(typePrefs, override) : {};
  return {
    ...typePrefs,
    ...sparse,
    videoMimeType: resolveSupportedMime(sparse.videoMimeType, caps.videoMimeTypes, typePrefs.videoMimeType),
    transform: sparse.transform ? { ...typePrefs.transform, ...sparse.transform } : typePrefs.transform,
    customLabel: sparse.customLabel,
    controls: sanitizePersistedCameraControls(sparse.controls),
    photoSettings: sparse.photoSettings ? { ...sparse.photoSettings } : {},
    hasDeviceOverride: !isEmptyObject(sparse),
  };
}

export function resolveMicDevicePrefs(typePrefs: MicTypePrefs, override: MicDeviceOverride | undefined, caps: EnvironmentCapabilities): ResolvedMicPrefs {
  const sparse = override ? computeMicDeviceDiff(typePrefs, override) : {};
  return {
    ...typePrefs,
    ...sparse,
    audioMimeType: resolveSupportedMime(sparse.audioMimeType, caps.audioMimeTypes, typePrefs.audioMimeType),
    dsp: sparse.dsp ? { ...typePrefs.dsp, ...sparse.dsp } : typePrefs.dsp,
    customLabel: sparse.customLabel,
    hasDeviceOverride: !isEmptyObject(sparse),
  };
}

export function computeSparsePatch<T extends object>(base: T, candidate: Partial<T>): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(candidate)) {
    if (val !== undefined && !shallowEqual((base as Record<string, unknown>)[key], val)) out[key] = val;
  }
  return out as Partial<T>;
}

export function computeCameraDeviceDiff(typePrefs: CameraTypePrefs, candidate: CameraDeviceOverride): CameraDeviceOverride {
  const { customLabel, controls, photoSettings, ...shared } = candidate;
  const out: Record<string, unknown> = { ...computeSparsePatch(typePrefs, shared) };
  if (customLabel?.trim()) out.customLabel = customLabel.trim();

  const cleanControls = sanitizePersistedCameraControls(controls);
  if (!isEmptyObject(cleanControls)) out.controls = cleanControls;

  if (photoSettings) {
    const cleanPhoto = Object.fromEntries(Object.entries(photoSettings).filter(([, v]) => v !== undefined && v !== ""));
    if (!isEmptyObject(cleanPhoto)) out.photoSettings = cleanPhoto;
  }
  return out as CameraDeviceOverride;
}

export function computeMicDeviceDiff(typePrefs: MicTypePrefs, candidate: MicDeviceOverride): MicDeviceOverride {
  const { customLabel, dsp, ...shared } = candidate;
  const out: Record<string, unknown> = { ...computeSparsePatch<Omit<MicTypePrefs, "dsp">>(typePrefs, shared) };
  if (customLabel?.trim()) out.customLabel = customLabel.trim();
  if (dsp) {
    const sparseDsp = computeSparsePatch(typePrefs.dsp, dsp);
    if (!isEmptyObject(sparseDsp)) out.dsp = sparseDsp;
  }
  return out as MicDeviceOverride;
}

export function isEmptyObject(obj: object | undefined): boolean {
  return !obj || Object.keys(obj).length === 0;
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  return keysA.length === keysB.length && keysA.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
