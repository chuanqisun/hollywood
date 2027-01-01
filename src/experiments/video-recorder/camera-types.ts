import type { BehaviorSubject } from "rxjs";

export type RotationDeg = 0 | 90 | 180 | 270;

export type TransformRecordMode = "raw" | "baked";

export type ResolutionPresetId = "auto" | "2160p" | "1440p" | "1080p" | "720p" | "480p";

export type FpsPreset = "auto" | 24 | 30 | 60 | 120;

export type CameraRecordingStatus = "idle" | "recording" | "paused" | "stopping";

export type MasterRecordingStatus = "idle" | "recording" | "paused" | "stopping";

export interface VideoTransform {
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly rotationDeg: RotationDeg;
}

export interface ResolutionPreset {
  readonly id: ResolutionPresetId;
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
}

export interface MediaTrackNumericRange {
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

export interface ExtendedMediaTrackCapabilities extends Omit<MediaTrackCapabilities, "backgroundBlur"> {
  readonly focusMode?: readonly string[];
  readonly focusDistance?: MediaTrackNumericRange;
  readonly exposureMode?: readonly string[];
  readonly exposureTime?: MediaTrackNumericRange;
  readonly exposureCompensation?: MediaTrackNumericRange;
  readonly iso?: MediaTrackNumericRange;
  readonly whiteBalanceMode?: readonly string[];
  readonly colorTemperature?: MediaTrackNumericRange;
  readonly brightness?: MediaTrackNumericRange;
  readonly contrast?: MediaTrackNumericRange;
  readonly saturation?: MediaTrackNumericRange;
  readonly sharpness?: MediaTrackNumericRange;
  readonly zoom?: MediaTrackNumericRange;
  readonly pan?: MediaTrackNumericRange;
  readonly tilt?: MediaTrackNumericRange;
  readonly torch?: boolean;
  readonly backgroundBlur?: readonly boolean[] | boolean;
  readonly eyeGazeCorrection?: readonly boolean[] | boolean;
  readonly faceFraming?: readonly boolean[] | boolean;
}

export interface ExtendedMediaTrackSettings extends MediaTrackSettings {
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

export interface ExtendedMediaTrackConstraintSet extends MediaTrackConstraintSet {
  focusMode?: string;
  focusDistance?: number;
  exposureMode?: string;
  exposureTime?: number;
  exposureCompensation?: number;
  iso?: number;
  whiteBalanceMode?: string;
  colorTemperature?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  sharpness?: number;
  zoom?: number | boolean;
  pan?: number | boolean;
  tilt?: number | boolean;
  torch?: boolean;
  backgroundBlur?: boolean;
  eyeGazeCorrection?: boolean;
  faceFraming?: boolean;
}

export interface ExtendedMediaTrackConstraints extends MediaTrackConstraints {
  pan?: number | boolean;
  tilt?: number | boolean;
  zoom?: number | boolean;
  advanced?: ExtendedMediaTrackConstraintSet[];
}

export interface VideoDeviceOption {
  readonly deviceId: string;
  readonly groupId: string;
  readonly label: string;
  readonly isPlaceholderLabel: boolean;
}

export interface CameraTelemetry {
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly recordedBytes: number;
  readonly totalVideoFrames: number;
  readonly droppedVideoFrames: number;
}

export interface CameraState {
  readonly label: string;
  readonly armed: boolean;
  readonly requestPtz: boolean;
  readonly hasAudio: boolean;
  readonly resolutionPreset: ResolutionPresetId;
  readonly fpsPreset: FpsPreset;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly recordingStatus: CameraRecordingStatus;
  readonly capabilities: ExtendedMediaTrackCapabilities;
  readonly settings: ExtendedMediaTrackSettings;
  readonly telemetry: CameraTelemetry;
  readonly trackEnded: boolean;
  readonly controlError: string | null;
  readonly formatError: string | null;
}

export interface CameraSession {
  readonly id: string;
  readonly index: number;
  readonly deviceId: string;
  readonly stream: MediaStream;
  readonly videoTrack: MediaStreamTrack;
  readonly audioTrack: MediaStreamTrack | null;
  readonly state$: BehaviorSubject<CameraState>;
}

export interface RecordingSettings {
  readonly mimeType: string;
  readonly videoBitsPerSecond: number;
  readonly timesliceMs: number;
}

export interface RecordedClip {
  readonly id: string;
  readonly sessionId: string;
  readonly cameraId: string;
  readonly cameraLabel: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly recordedAtIso: string;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly ffmpegFilter: string | null;
  readonly hasAudio: boolean;
  readonly savedToFolder: boolean;
  readonly objectUrl: string | null;
  readonly blob: Blob | null;
  readonly cameraSettingsSnapshot: ExtendedMediaTrackSettings;
}

export interface WritableFileStreamLike {
  write(data: Blob | string): Promise<void>;
  close(): Promise<void>;
}

export interface FileHandleLike {
  readonly name: string;
  createWritable(): Promise<WritableFileStreamLike>;
  getFile(): Promise<File>;
}

export interface DirectoryHandleLike {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
}

export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { id: "auto", label: "Auto" },
  { id: "2160p", label: "4K (3840×2160)", width: 3840, height: 2160 },
  { id: "1440p", label: "1440p (2560×1440)", width: 2560, height: 1440 },
  { id: "1080p", label: "1080p (1920×1080)", width: 1920, height: 1080 },
  { id: "720p", label: "720p (1280×720)", width: 1280, height: 720 },
  { id: "480p", label: "480p (854×480)", width: 854, height: 480 },
];

export const FPS_PRESETS: readonly { readonly value: FpsPreset; readonly label: string }[] = [
  { value: "auto", label: "Auto FPS" },
  { value: 24, label: "24 fps" },
  { value: 30, label: "30 fps" },
  { value: 60, label: "60 fps" },
  { value: 120, label: "120 fps" },
];

export const VIDEO_BITRATE_PRESETS: readonly { readonly bps: number; readonly label: string }[] = [
  { bps: 2_000_000, label: "2 Mbps" },
  { bps: 5_000_000, label: "5 Mbps" },
  { bps: 8_000_000, label: "8 Mbps" },
  { bps: 12_000_000, label: "12 Mbps" },
  { bps: 20_000_000, label: "20 Mbps" },
  { bps: 35_000_000, label: "35 Mbps" },
];

export const TIMESLICE_PRESETS: readonly { readonly ms: number; readonly label: string }[] = [
  { ms: 250, label: "250 ms" },
  { ms: 500, label: "500 ms" },
  { ms: 1000, label: "1000 ms" },
  { ms: 2000, label: "2000 ms" },
  { ms: 0, label: "Single chunk" },
];
