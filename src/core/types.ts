import type { BehaviorSubject } from "rxjs";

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

export interface ScreenCaptureOptionsInput {
  readonly displaySurface: "auto" | "monitor" | "window" | "browser";
  readonly monitorTypeSurfaces: "include" | "exclude";
  readonly selfBrowserSurface: "exclude" | "include";
  readonly surfaceSwitching: "include" | "exclude";
  readonly cursor: "always" | "motion" | "never";
  readonly requestAudio: boolean;
  readonly systemAudio: "include" | "exclude";
  readonly windowAudio: "window" | "system" | "exclude";
  readonly suppressLocalAudioPlayback: boolean;
  readonly restrictOwnAudio: boolean;
  readonly focusBehavior: "default" | "no-focus-change" | "focus-captured-surface";
  readonly frameRate: number | "auto";
}

export interface SystemAudioOptionsInput {
  readonly systemAudio: "include" | "exclude";
  readonly windowAudio: "window" | "system" | "exclude";
  readonly suppressLocalAudioPlayback: boolean;
  readonly restrictOwnAudio: boolean;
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

export interface SourceBaseState {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
  readonly armed: boolean;
  readonly ended: boolean;
  readonly recordingBytes: number;
  readonly error: string | null;
  readonly rawCapabilities: Record<string, unknown> | null;
  readonly rawSettings: Record<string, unknown> | null;
}

export interface CameraSourceState extends SourceBaseState {
  readonly kind: "camera";
  readonly deviceId: string;
  readonly requestPtz: boolean;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly droppedFrames: number;
  readonly pausePreviewOnRec: boolean;
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly controls: CameraControlValues;
  readonly photoCapabilities: PhotoCapabilitiesSummary | null;
  readonly photoSettings: PhotoSettingsInput;
  readonly photoFormat: PhotoFormat;
  readonly photoQuality: number;
  readonly photoApplyTransform: boolean;
  readonly photoEngine: PhotoCaptureEngine;
  readonly lastSnapAt: number | null;
}

export interface ScreenSourceState extends SourceBaseState {
  readonly kind: "screen";
  readonly displaySurface: string;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly droppedFrames: number;
  readonly pausePreviewOnRec: boolean;
  readonly captureOptions: ScreenCaptureOptionsInput;
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly contentHint: VideoContentHint;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly photoFormat: PhotoFormat;
  readonly zoomLevel: number | null;
  readonly canControlZoom: boolean;
}

export interface AudioSourceState extends SourceBaseState {
  readonly kind: "mic" | "system-audio";
  readonly deviceId: string;
  readonly sampleRate: number;
  readonly channelCount: number;
  readonly muted: boolean;
  readonly gain: number;
  readonly recordProcessedGain: boolean;
  readonly monitorEnabled: boolean;
  readonly monitorSinkId: string;
  readonly audioEngine: AudioRecordEngine;
  readonly audioMimeType: string;
  readonly audioBitsPerSecond: number;
  readonly dsp: MicDspSettings;
  readonly systemAudioOptions?: SystemAudioOptionsInput;
  readonly clipCount: number;
  readonly peakDb: number;
  readonly rmsDb: number;
}

export type SourceState = CameraSourceState | ScreenSourceState | AudioSourceState;

export interface CaptureControllerLike {
  readonly zoomLevel?: number;
  setFocusBehavior?: (behavior: "focus-captured-surface" | "no-focus-change") => void;
  increaseZoomLevel?: () => Promise<void>;
  decreaseZoomLevel?: () => Promise<void>;
  resetZoomLevel?: () => Promise<void>;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

export interface SourceEntry {
  readonly id: string;
  readonly kind: SourceKind;
  readonly state$: BehaviorSubject<SourceState>;
  readonly stream$: BehaviorSubject<MediaStream>;
  controller?: CaptureControllerLike | null;
}

export interface RecordingDefaults {
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly audioEngine: AudioRecordEngine;
  readonly audioMimeType: string;
  readonly audioBitsPerSecond: number;
  readonly timesliceMs: number;
}

export type TransportStatus = "idle" | "recording" | "paused" | "stopping";

export interface TransportState {
  readonly status: TransportStatus;
  readonly sessionId: string | null;
  readonly elapsedMs: number;
  readonly totalBytes: number;
  readonly activeStemCount: number;
}

export interface RecordedStem {
  readonly id: string;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly sourceKind: SourceKind;
  readonly sourceLabel: string;
  readonly trackKind: "video" | "audio" | "muxed";
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly savedToDisk: boolean;
  readonly opfsPath: string | null;
  readonly objectUrl: string | null;
  readonly thumbnailDataUrl?: string | null;
  readonly waveformPeaks?: readonly number[];
  readonly transform?: VideoTransform;
  readonly transformMode?: TransformRecordMode;
  readonly ffmpegFilter?: string | null;
  readonly width?: number;
  readonly height?: number;
  readonly sampleRate?: number;
  readonly channelCount?: number;
}

export interface RecordedTake {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationMs: number;
  readonly outputFolderName: string | null;
  readonly manifestPath: string | null;
  readonly stems: readonly RecordedStem[];
  readonly manifestJson: string;
}

export interface CapturedPhoto {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
  readonly engineUsed: "takePhoto" | "grabFrame" | "canvas";
  readonly transform: VideoTransform;
  readonly transformApplied: boolean;
  readonly capturedAtIso: string;
  readonly opfsPath: string | null;
  readonly thumbnailDataUrl: string | null;
  readonly objectUrl: string | null;
  readonly blob: Blob | null;
  readonly settingsSnapshot: Record<string, unknown> | null;
}

export interface StoredTakeOutput {
  readonly kind: "take";
  readonly id: string;
  readonly createdAtMs: number;
  readonly take: RecordedTake;
}

export interface StoredPhotoOutput {
  readonly kind: "photo";
  readonly id: string;
  readonly createdAtMs: number;
  readonly photo: CapturedPhoto;
}

export type OutputFeedItem = StoredTakeOutput | StoredPhotoOutput;

export type VaultWriteData =
  | Blob
  | ArrayBuffer
  | ArrayBufferView
  | string
  | {
      readonly type: "write";
      readonly position: number;
      readonly data: Blob | ArrayBuffer | ArrayBufferView | string;
    };

export interface VaultWritable {
  write(data: VaultWriteData): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface StorageUsageEstimate {
  readonly usageBytes: number;
  readonly quotaBytes: number;
  readonly persisted: boolean;
}

export interface VaultStorage {
  readonly kind: "opfs" | "memory";
  openWritable(relativePath: string): Promise<VaultWritable>;
  writeFile(relativePath: string, data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>;
  readText(relativePath: string): Promise<string | null>;
  readBlob(relativePath: string, mimeType?: string): Promise<Blob | null>;
  deletePath(relativePath: string): Promise<void>;
  clearAll(): Promise<void>;
  estimateUsage(): Promise<StorageUsageEstimate | null>;
}

export interface DirectoryWritableLike extends WritableStream<unknown> {
  write(data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>;
  close(): Promise<void>;
}

export interface DirectoryFileHandleLike {
  createWritable(): Promise<DirectoryWritableLike>;
}

export interface DirectoryHandleLike {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DirectoryFileHandleLike>;
  getDirectoryHandle?(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}

export interface EnvironmentCapabilities {
  readonly getUserMedia: boolean;
  readonly getDisplayMedia: boolean;
  readonly imageCapture: boolean;
  readonly captureController: boolean;
  readonly audioWorklet: boolean;
  readonly setSinkId: boolean;
  readonly selectAudioOutput: boolean;
  readonly showDirectoryPicker: boolean;
  readonly videoMimeTypes: readonly string[];
  readonly audioMimeTypes: readonly string[];
  readonly supportedConstraints: Record<string, boolean>;
}
