import type { BehaviorSubject, Subject } from "rxjs";

export type RotationDegrees = 0 | 90 | 180 | 270;

export interface TransformState {
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly rotation: RotationDegrees;
}

export type ResolutionPresetId = "max" | "4k" | "1440p" | "1080p" | "720p";

export interface ResolutionPreset {
  readonly id: ResolutionPresetId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export type CaptureEngineMode = "auto" | "takePhoto" | "grabFrame" | "canvas";
export type ResolvedCaptureEngine = "takePhoto" | "grabFrame" | "canvas";
export type OutputImageFormat = "image/png" | "image/jpeg" | "image/webp";
export type TimerSeconds = 0 | 3 | 5 | 10;
export type BurstCount = 1 | 3 | 5;
export type BurstIntervalMs = 150 | 250 | 500 | 1000;

export interface CaptureConfig {
  readonly engine: CaptureEngineMode;
  readonly format: OutputImageFormat;
  readonly quality: number;
  readonly timerSeconds: TimerSeconds;
  readonly burstCount: BurstCount;
  readonly burstIntervalMs: BurstIntervalMs;
  readonly applyTransformToSaved: boolean;
  readonly showRuleOfThirds: boolean;
}

export interface RangeCapability {
  readonly min: number;
  readonly max: number;
  readonly step?: number;
}

export interface TrackCapabilitiesMap {
  readonly focusMode?: readonly string[];
  readonly focusDistance?: RangeCapability;
  readonly exposureMode?: readonly string[];
  readonly exposureTime?: RangeCapability;
  readonly exposureCompensation?: RangeCapability;
  readonly iso?: RangeCapability;
  readonly whiteBalanceMode?: readonly string[];
  readonly colorTemperature?: RangeCapability;
  readonly brightness?: RangeCapability;
  readonly contrast?: RangeCapability;
  readonly saturation?: RangeCapability;
  readonly sharpness?: RangeCapability;
  readonly zoom?: RangeCapability;
  readonly pan?: RangeCapability;
  readonly tilt?: RangeCapability;
  readonly torch?: boolean;
  readonly backgroundBlur?: readonly boolean[];
  readonly eyeGazeCorrection?: readonly boolean[];
  readonly faceFraming?: readonly boolean[];
  readonly width?: RangeCapability;
  readonly height?: RangeCapability;
  readonly frameRate?: RangeCapability;
  readonly [key: string]: unknown;
}

export interface TrackSettingsMap {
  readonly deviceId?: string;
  readonly groupId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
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
  readonly [key: string]: unknown;
}

export type FillLightMode = "auto" | "off" | "flash";
export type RedEyeReductionCapability = "never" | "always" | "controllable";

export interface PhotoCapabilitiesLike {
  readonly imageWidth?: RangeCapability;
  readonly imageHeight?: RangeCapability;
  readonly fillLightMode?: readonly FillLightMode[];
  readonly redEyeReduction?: RedEyeReductionCapability;
  readonly [key: string]: unknown;
}

export interface PhotoSettingsLike {
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly fillLightMode?: FillLightMode;
  readonly redEyeReduction?: boolean;
  readonly [key: string]: unknown;
}

export interface ImageCaptureLike {
  readonly track: MediaStreamTrack;
  takePhoto?: (photoSettings?: PhotoSettingsLike) => Promise<Blob>;
  grabFrame?: () => Promise<ImageBitmap>;
  getPhotoCapabilities?: () => Promise<PhotoCapabilitiesLike>;
  getPhotoSettings?: () => Promise<PhotoSettingsLike>;
}

export interface ImageCaptureConstructorLike {
  new (track: MediaStreamTrack): ImageCaptureLike;
  prototype: Partial<ImageCaptureLike>;
}

export interface FileSystemWritableFileStreamLike {
  write: (data: Blob | string) => Promise<void>;
  close: () => Promise<void>;
}

export interface FileSystemFileHandleLike {
  createWritable: () => Promise<FileSystemWritableFileStreamLike>;
}

export interface FileSystemDirectoryHandleLike {
  readonly name: string;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileSystemFileHandleLike>;
}

export interface CameraDeviceInfo {
  readonly deviceId: string;
  readonly label: string;
  readonly groupId: string;
}

export type TrackControlKey =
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

export interface CameraSessionState {
  readonly label: string;
  readonly presetId: ResolutionPresetId;
  readonly ptzRequested: boolean;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly trackCapabilities: TrackCapabilitiesMap | null;
  readonly trackSettings: TrackSettingsMap | null;
  readonly photoCapabilities: PhotoCapabilitiesLike | null;
  readonly photoSettings: PhotoSettingsLike | null;
  readonly desiredPhotoSettings: PhotoSettingsLike;
  readonly transform: TransformState;
  readonly lastError: string | null;
  readonly isEnded: boolean;
  readonly isApplying: boolean;
  readonly isCapturing: boolean;
}

export interface CameraSession {
  readonly id: string;
  readonly deviceId: string;
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  readonly imageCapture: ImageCaptureLike | null;
  readonly state$: BehaviorSubject<CameraSessionState>;
  readonly videoElRef: { current: HTMLVideoElement | null };
  readonly flash$: Subject<number>;
}

export interface CapturedPhotoSettingsSnapshot {
  readonly trackSettings: TrackSettingsMap | null;
  readonly photoSettings: PhotoSettingsLike | null;
}

export interface CapturedPhoto {
  readonly id: string;
  readonly filename: string;
  readonly cameraId: string;
  readonly deviceId: string;
  readonly cameraLabel: string;
  readonly blob: Blob;
  readonly objectUrl: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly requestedEngine: CaptureEngineMode;
  readonly actualEngine: ResolvedCaptureEngine;
  readonly reencoded: boolean;
  readonly fallbackReason: string | null;
  readonly transform: TransformState;
  readonly transformAppliedToFile: boolean;
  readonly capturedAtIso: string;
  readonly burstIndex: number | null;
  readonly burstTotal: number | null;
  readonly settingsSnapshot: CapturedPhotoSettingsSnapshot;
}

export interface CaptureSequenceStatus {
  readonly active: boolean;
  readonly phase: "idle" | "countdown" | "burst";
  readonly targetCameraIds: readonly string[];
  readonly countdownRemaining: number;
  readonly burstShotCurrent: number;
  readonly burstShotTotal: number;
}

export interface ProbeItem {
  readonly name: string;
  readonly category: "api" | "constraint";
  readonly supported: boolean;
  readonly detail: string;
}

export interface CapabilityProbeReport {
  readonly probedAtIso: string;
  readonly apiItems: readonly ProbeItem[];
  readonly constraintItems: readonly ProbeItem[];
  readonly rawSupportedConstraints: Record<string, boolean>;
  readonly supportedCount: number;
  readonly totalCount: number;
}

export interface ManifestPhotoEntry {
  readonly id: string;
  readonly filename: string;
  readonly cameraId: string;
  readonly deviceId: string;
  readonly cameraLabel: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly requestedEngine: CaptureEngineMode;
  readonly actualEngine: ResolvedCaptureEngine;
  readonly reencoded: boolean;
  readonly fallbackReason: string | null;
  readonly transform: TransformState;
  readonly transformAppliedToFile: boolean;
  readonly capturedAtIso: string;
  readonly burstIndex: number | null;
  readonly burstTotal: number | null;
  readonly settingsSnapshot: CapturedPhotoSettingsSnapshot;
}

export interface GalleryManifest {
  readonly schemaVersion: 1;
  readonly exportedAtIso: string;
  readonly photoCount: number;
  readonly photos: readonly ManifestPhotoEntry[];
}
