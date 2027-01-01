import type { BehaviorSubject } from "rxjs";

export type DisplaySurfaceHint = "auto" | "monitor" | "window" | "browser";
export type IncludeExclude = "include" | "exclude";
export type CursorHint = "always" | "motion" | "never";
export type TriStateBool = "auto" | "true" | "false";
export type WindowAudioOption = "window" | "system" | "exclude";
export type FrameRateOption = "auto" | 15 | 30 | 60 | 120;
export type MaxResolutionOption = "native" | "1920x1080" | "2560x1440" | "3840x2160";
export type FocusBehaviorOption = "default" | "no-focus-change" | "focus-captured-surface";
export type ContentHintOption = "" | "detail" | "text" | "motion";
export type RotationDegrees = 0 | 90 | 180 | 270;
export type TransformRecordMode = "raw" | "baked";
export type SurfaceAudioMode = "muxed" | "split" | "video-only";
export type SurfaceStatus = "live" | "recording" | "paused" | "ended";
export type SessionStatus = "idle" | "recording" | "paused";
export type RegionMode = "none" | "cropped" | "restricted";
export type ArtifactKind = "muxed" | "video" | "audio";

export interface PreviewTransform {
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly rotate: RotationDegrees;
}

export interface CaptureConfig {
  readonly displaySurface: DisplaySurfaceHint;
  readonly monitorTypeSurfaces: IncludeExclude;
  readonly selfBrowserSurface: IncludeExclude;
  readonly preferCurrentTab: boolean;
  readonly surfaceSwitching: IncludeExclude;
  readonly cursor: CursorHint;
  readonly logicalSurface: TriStateBool;
  readonly requestAudio: boolean;
  readonly systemAudio: IncludeExclude;
  readonly windowAudio: WindowAudioOption;
  readonly suppressLocalAudioPlayback: boolean;
  readonly restrictOwnAudio: boolean;
  readonly frameRate: FrameRateOption;
  readonly maxResolution: MaxResolutionOption;
  readonly focusBehavior: FocusBehaviorOption;
  readonly contentHint: ContentHintOption;
}

export interface RecorderConfig {
  readonly videoMimeType: string;
  readonly audioMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly timesliceMs: number;
}

export interface CaptureControllerLike {
  readonly zoomLevel?: number;
  setFocusBehavior?(behavior: "focus-captured-surface" | "no-focus-change"): void;
  getSupportedZoomLevels?(): number[];
  increaseZoomLevel?(): Promise<void>;
  decreaseZoomLevel?(): Promise<void>;
  resetZoomLevel?(): Promise<void>;
  forwardWheel?(element: HTMLElement | null): Promise<void>;
  addEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface CaptureControllerConstructorLike {
  new (): CaptureControllerLike;
  readonly prototype: CaptureControllerLike;
}

export interface CropTargetLike {
  readonly __brand?: "CropTarget";
}

export interface RestrictionTargetLike {
  readonly __brand?: "RestrictionTarget";
}

export interface BrowserCaptureMediaStreamTrackLike extends MediaStreamTrack {
  cropTo?(target: CropTargetLike | null): Promise<void>;
  restrictTo?(target: RestrictionTargetLike | null): Promise<void>;
}

export interface ExtendedDisplayVideoConstraints extends MediaTrackConstraints {
  displaySurface?: "monitor" | "window" | "browser";
  cursor?: CursorHint;
  logicalSurface?: boolean;
}

export interface ExtendedDisplayAudioConstraints extends MediaTrackConstraints {
  suppressLocalAudioPlayback?: boolean;
  restrictOwnAudio?: boolean;
}

export interface ExtendedDisplayMediaStreamOptions {
  video: ExtendedDisplayVideoConstraints | boolean;
  audio: ExtendedDisplayAudioConstraints | boolean;
  controller?: CaptureControllerLike;
  monitorTypeSurfaces?: IncludeExclude;
  selfBrowserSurface?: IncludeExclude;
  preferCurrentTab?: boolean;
  surfaceSwitching?: IncludeExclude;
  systemAudio?: IncludeExclude;
  windowAudio?: WindowAudioOption;
}

export interface FileSystemWritableFileStreamLike {
  write(data: Blob | string | ArrayBufferView | ArrayBuffer): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  readonly name: string;
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
  getFile(): Promise<File>;
}

export interface FileSystemDirectoryHandleLike {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
}

export interface CodecSupportItem {
  readonly mimeType: string;
  readonly label: string;
  readonly supported: boolean;
}

export interface CaptureControllerProbe {
  readonly supported: boolean;
  readonly setFocusBehavior: boolean;
  readonly increaseZoomLevel: boolean;
  readonly decreaseZoomLevel: boolean;
  readonly resetZoomLevel: boolean;
  readonly getSupportedZoomLevels: boolean;
  readonly forwardWheel: boolean;
  readonly zoomLevel: boolean;
}

export type DisplayConstraintKey =
  | "displaySurface"
  | "cursor"
  | "logicalSurface"
  | "suppressLocalAudioPlayback"
  | "restrictOwnAudio"
  | "frameRate"
  | "width"
  | "height"
  | "resizeMode";

export interface CapabilityReport {
  readonly getDisplayMedia: boolean;
  readonly captureController: CaptureControllerProbe;
  readonly regionCapture: boolean;
  readonly elementCapture: boolean;
  readonly supportedConstraints: Readonly<Record<DisplayConstraintKey, boolean>>;
  readonly videoCodecs: readonly CodecSupportItem[];
  readonly audioCodecs: readonly CodecSupportItem[];
  readonly webCodecsVideoEncoder: boolean;
  readonly showDirectoryPicker: boolean;
  readonly opfs: boolean;
}

export interface SurfaceState {
  readonly id: string;
  readonly label: string;
  readonly armed: boolean;
  readonly status: SurfaceStatus;
  readonly displaySurface: string;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  readonly cursor: string;
  readonly hasAudio: boolean;
  readonly audioLabel: string;
  readonly contentHint: ContentHintOption;
  readonly audioMode: SurfaceAudioMode;
  readonly transform: PreviewTransform;
  readonly transformMode: TransformRecordMode;
  readonly zoomLevel: number | null;
  readonly supportedZoomLevels: readonly number[];
  readonly zoomSupported: boolean;
  readonly wheelForwardSupported: boolean;
  readonly wheelForwardActive: boolean;
  readonly focusBehaviorApplied: string;
  readonly regionMode: RegionMode;
  readonly regionStatus: string;
  readonly recordedVideoBytes: number;
  readonly recordedAudioBytes: number;
  readonly droppedFrames: number;
  readonly totalFrames: number;
  readonly settingsSnapshot: Record<string, unknown>;
  readonly capabilitiesSnapshot: Record<string, unknown>;
  readonly audioSettingsSnapshot: Record<string, unknown> | null;
  readonly lastError: string | null;
}

export interface SurfaceEntry {
  readonly id: string;
  readonly stream: MediaStream;
  readonly videoTrack: BrowserCaptureMediaStreamTrackLike;
  readonly audioTrack: MediaStreamTrack | null;
  readonly controller: CaptureControllerLike | null;
  readonly state$: BehaviorSubject<SurfaceState>;
  readonly capturedAtIso: string;
  readonly captureOptionsSummary: Record<string, unknown>;
}

export interface RecordedArtifact {
  readonly id: string;
  readonly sessionId: string;
  readonly surfaceId: string;
  readonly surfaceLabel: string;
  readonly displaySurface: string;
  readonly kind: ArtifactKind;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  readonly transform: PreviewTransform;
  readonly transformMode: TransformRecordMode;
  readonly ffmpegFilter: string | null;
  readonly createdAtIso: string;
  readonly blobUrl: string | null;
  readonly savedToDisk: boolean;
  readonly droppedFrames: number;
  readonly totalFrames: number;
  readonly endedEarly: boolean;
}

export interface SessionManifestSurface {
  readonly surfaceId: string;
  readonly label: string;
  readonly displaySurface: string;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  readonly hasAudio: boolean;
  readonly audioMode: SurfaceAudioMode;
  readonly contentHint: ContentHintOption;
  readonly transform: PreviewTransform;
  readonly transformMode: TransformRecordMode;
  readonly ffmpegFilter: string | null;
  readonly droppedFrames: number;
  readonly totalFrames: number;
  readonly endedEarly: boolean;
}

export interface SessionManifestFile {
  readonly filename: string;
  readonly surfaceId: string;
  readonly surfaceLabel: string;
  readonly kind: ArtifactKind;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly savedToDisk: boolean;
  readonly transformMode: TransformRecordMode;
  readonly ffmpegFilter: string | null;
}

export interface SessionManifest {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly stoppedAtIso: string;
  readonly durationMs: number;
  readonly recorderConfig: RecorderConfig;
  readonly userAgent: string;
  readonly surfaces: readonly SessionManifestSurface[];
  readonly files: readonly SessionManifestFile[];
}

export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = {
  displaySurface: "auto",
  monitorTypeSurfaces: "include",
  selfBrowserSurface: "exclude",
  preferCurrentTab: false,
  surfaceSwitching: "include",
  cursor: "always",
  logicalSurface: "auto",
  requestAudio: true,
  systemAudio: "include",
  windowAudio: "window",
  suppressLocalAudioPlayback: false,
  restrictOwnAudio: true,
  frameRate: "auto",
  maxResolution: "native",
  focusBehavior: "no-focus-change",
  contentHint: "",
};

export const BITRATE_PRESETS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 2_000_000, label: "2 Mbps" },
  { value: 5_000_000, label: "5 Mbps" },
  { value: 10_000_000, label: "10 Mbps" },
  { value: 16_000_000, label: "16 Mbps" },
  { value: 25_000_000, label: "25 Mbps" },
  { value: 40_000_000, label: "40 Mbps" },
];

export const TIMESLICE_PRESETS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 250, label: "250 ms" },
  { value: 500, label: "500 ms" },
  { value: 1000, label: "1 s" },
  { value: 2500, label: "2.5 s" },
  { value: 5000, label: "5 s" },
];
