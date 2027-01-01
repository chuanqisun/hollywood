import type { BehaviorSubject } from "rxjs";
import type {
  AudioMeterReading,
  AudioRecordEngine,
  CameraControlValues,
  CaptureControllerLike,
  MicDspSettings,
  PhotoCapabilitiesSummary,
  PhotoCaptureEngine,
  PhotoFormat,
  PhotoSettingsInput,
  SourceKind,
  TransformRecordMode,
  VideoContentHint,
  VideoTransform,
} from "../../shared/media-types";
import type { StagedPhotoPayload } from "../outputs/outputs-controller";

export type CameraControlKey = keyof CameraControlValues;

export interface VisualLiveTelemetry {
  readonly width: number;
  readonly height: number;
  readonly droppedFrames: number;
}

export interface AudioLiveTelemetry {
  readonly rmsDb: number;
  readonly peakDb: number;
  readonly clipCount: number;
}

export interface SourceBaseState {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
  readonly hardwareLabel: string;
  readonly armed: boolean;
  readonly ended: boolean;
  readonly recordingBytes: number;
  readonly error: string | null;
  readonly rawCapabilities: Record<string, unknown> | null;
  readonly rawSettings: Record<string, unknown> | null;
  readonly hasCustomPrefs: boolean;
}

export interface CameraSourceState extends SourceBaseState {
  readonly kind: "camera";
  readonly deviceId: string;
  readonly requestPtz: boolean;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly pausePreviewOnRec: boolean;
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly transform: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly controls: CameraControlValues;
  readonly photoCapabilities: PhotoCapabilitiesSummary | null;
  readonly photoSettings: PhotoSettingsInput;
  readonly photoFormat: PhotoFormat;
  readonly photoApplyTransform: boolean;
  readonly photoEngine: PhotoCaptureEngine;
}

export interface ScreenSourceState extends SourceBaseState {
  readonly kind: "screen";
  readonly displaySurface: string;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly pausePreviewOnRec: boolean;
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
}

export type SourceState = CameraSourceState | ScreenSourceState | AudioSourceState;

export interface BaseSourceHandle<TState extends SourceState = SourceState> {
  readonly id: string;
  readonly kind: TState["kind"];
  readonly state$: BehaviorSubject<TState>;
  readonly stream$: BehaviorSubject<MediaStream>;
  setArmed(armed: boolean): void;
  setRecordingBytes(bytes: number): void;
  markEnded(): void;
  rename(label: string): void;
  dispose(): void;
}

export interface CameraSourceHandle extends BaseSourceHandle<CameraSourceState> {
  readonly kind: "camera";
  readonly telemetry$: BehaviorSubject<VisualLiveTelemetry>;
  updateTelemetry(width: number, height: number, droppedFrames: number): void;
  switchDeviceOrPtz(deviceId: string, requestPtz: boolean): Promise<void>;
  applyDimensions(width: number, height: number, frameRate?: number): Promise<void>;
  updateRecording(patch: Partial<Pick<CameraSourceState, "videoMimeType" | "videoBitsPerSecond" | "pausePreviewOnRec" | "transformMode">>): void;
  setTransform(transform: VideoTransform): void;
  applyControl(key: CameraControlKey, value: string | number | boolean): Promise<void>;
  refreshTrackSettings(): void;
  resetControls(): Promise<void>;
  updatePhotoConfig(patch: Partial<Pick<CameraSourceState, "photoFormat" | "photoApplyTransform" | "photoEngine">>): void;
  updatePhotoSettings(patch: Partial<PhotoSettingsInput>): void;
  capturePhoto(videoEl: HTMLVideoElement | null): Promise<StagedPhotoPayload>;
  saveAsTypeDefault(): void;
  resetToDefaults(): Promise<void>;
}

export interface ScreenSourceHandle extends BaseSourceHandle<ScreenSourceState> {
  readonly kind: "screen";
  readonly telemetry$: BehaviorSubject<VisualLiveTelemetry>;
  controller: CaptureControllerLike | null;
  updateTelemetry(width: number, height: number, droppedFrames: number): void;
  recapture(): Promise<AudioSourceHandle | null>;
  updateRecording(
    patch: Partial<Pick<ScreenSourceState, "videoMimeType" | "videoBitsPerSecond" | "pausePreviewOnRec" | "transformMode" | "photoFormat">>,
  ): void;
  setTransform(transform: VideoTransform): void;
  setContentHint(hint: VideoContentHint): void;
  zoom(action: "in" | "out" | "reset"): Promise<void>;
  capturePhoto(videoEl: HTMLVideoElement | null): Promise<StagedPhotoPayload>;
  resetToDefaults(): void;
}

export interface AudioSourceHandle extends BaseSourceHandle<AudioSourceState> {
  readonly kind: "mic" | "system-audio";
  readonly meter$: BehaviorSubject<AudioLiveTelemetry>;
  switchMicDevice(deviceId: string): Promise<void>;
  recaptureSystemAudio(): Promise<void>;
  updateRecording(patch: Partial<Pick<AudioSourceState, "audioEngine" | "audioMimeType" | "audioBitsPerSecond">>): void;
  setGain(gain: number): void;
  setMuted(muted: boolean): void;
  setRecordProcessed(processed: boolean): void;
  setMonitor(enabled: boolean, sinkId: string): void;
  applyDsp(dsp: MicDspSettings): Promise<void>;
  sampleMeter(nowMs: number): AudioMeterReading | null;
  resetClips(): void;
  saveAsTypeDefault(): void;
  resetToDefaults(): Promise<void>;
}

export type SourceHandle = CameraSourceHandle | ScreenSourceHandle | AudioSourceHandle;
