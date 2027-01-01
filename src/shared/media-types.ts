export type SourceKind = "camera" | "screen" | "mic" | "system-audio";
export type VisualSourceKind = "camera" | "screen";
export type AudioSourceKind = "mic" | "system-audio";

export type RotationDegrees = 0 | 90 | 180 | 270;
export type TransformRecordMode = "raw" | "baked";
export type VideoContentHint = "" | "detail" | "text" | "motion";
export type AudioRecordEngine = "wav-16" | "wav-32f" | "media-recorder";
export type EchoCancellationMode = "false" | "true" | "remote-only" | "all";
export type PhotoFormat = "image/png" | "image/jpeg" | "image/webp";
export type PhotoCaptureEngine = "auto" | "takePhoto" | "grabFrame" | "canvas";

export interface VideoTransform {
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly rotation: RotationDegrees;
}

export interface RangeSpec {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface DeviceOption {
  readonly deviceId: string;
  readonly groupId: string;
  readonly kind: MediaDeviceKind;
  readonly label: string;
}

export interface CameraControlValues {
  readonly focusMode?: string;
  readonly focusDistance?: number;
  readonly exposureMode?: string;
  readonly exposureTime?: number;
  readonly exposureCompensation?: number;
  readonly iso?: number;
  readonly whiteBalanceMode?: string;
  readonly colorTemperature?: number;
  readonly brightness?: number;
  readonly contrast?: number;
  readonly saturation?: number;
  readonly sharpness?: number;
  readonly zoom?: number;
  readonly pan?: number;
  readonly tilt?: number;
  readonly torch?: boolean;
  readonly backgroundBlur?: boolean;
  readonly eyeGazeCorrection?: boolean;
  readonly faceFraming?: boolean;
}

export interface PhotoCapabilitiesSummary {
  readonly imageWidth?: RangeSpec;
  readonly imageHeight?: RangeSpec;
  readonly fillLightMode?: readonly string[];
  readonly redEyeReduction?: "never" | "always" | "controllable";
}

export interface PhotoSettingsInput {
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly fillLightMode?: string;
  readonly redEyeReduction?: boolean;
}

export interface MicDspSettings {
  readonly echoCancellation: EchoCancellationMode;
  readonly noiseSuppression: boolean;
  readonly autoGainControl: boolean;
  readonly voiceIsolation: boolean;
  readonly channelCount: number | "auto";
  readonly sampleRate: number | "auto";
}

export interface DimensionPreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export interface AudioMeterReading {
  readonly rms: number;
  readonly peak: number;
  readonly rmsDb: number;
  readonly peakDb: number;
  readonly clipped: boolean;
}

export interface CaptureControllerLike {
  readonly zoomLevel?: number;
  setFocusBehavior?: (behavior: "focus-captured-surface" | "no-focus-change") => void;
  increaseZoomLevel?: () => Promise<void>;
  decreaseZoomLevel?: () => Promise<void>;
  resetZoomLevel?: () => Promise<void>;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}
