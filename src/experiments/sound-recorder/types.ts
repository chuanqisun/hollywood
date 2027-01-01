import type { BehaviorSubject } from "rxjs";

export type SourceKind = "mic" | "display";

export type EchoCancellationMode = "false" | "true" | "remote-only" | "all";
export type ChannelCountOption = "auto" | number;
export type SampleRateOption = "auto" | 44100 | 48000 | 96000;
export type SampleSizeOption = "auto" | 16 | 24;
export type LatencyOption = "auto" | 0.005 | 0.01 | 0.02 | 0.05;

export interface MicConstraintSettings {
  readonly deviceId: string;
  readonly echoCancellation: EchoCancellationMode;
  readonly noiseSuppression: boolean;
  readonly autoGainControl: boolean;
  readonly voiceIsolation: boolean;
  readonly channelCount: ChannelCountOption;
  readonly sampleRate: SampleRateOption;
  readonly sampleSize: SampleSizeOption;
  readonly latency: LatencyOption;
}

export type SystemAudioOption = "include" | "exclude";
export type WindowAudioOption = "window" | "system" | "exclude";
export type SelfBrowserSurfaceOption = "exclude" | "include";

export interface DisplayCaptureOptions {
  readonly systemAudio: SystemAudioOption;
  readonly windowAudio: WindowAudioOption;
  readonly suppressLocalAudioPlayback: boolean;
  readonly restrictOwnAudio: boolean;
  readonly selfBrowserSurface: SelfBrowserSurfaceOption;
  readonly preferCurrentTab: boolean;
}

export type RecordingEngine = "media-recorder" | "pcm-wav";
export type WavBitDepth = 16 | 32;
export type BitrateModeOption = "variable" | "constant";

export interface RecorderConfig {
  readonly engine: RecordingEngine;
  readonly mimeType: string;
  readonly audioBitsPerSecond: number;
  readonly audioBitrateMode: BitrateModeOption;
  readonly wavBitDepth: WavBitDepth;
}

export interface MeterReading {
  readonly rms: number;
  readonly peak: number;
  readonly rmsDb: number;
  readonly peakDb: number;
  readonly peakHoldDb: number;
  readonly clipping: boolean;
}

export interface AudioSourceState {
  readonly label: string;
  readonly kind: SourceKind;
  readonly armed: boolean;
  readonly muted: boolean;
  readonly gain: number;
  readonly recordProcessed: boolean;
  readonly monitoring: boolean;
  readonly monitorSinkId: string;
  readonly constraints: MicConstraintSettings;
  readonly displayOptions: DisplayCaptureOptions | null;
  readonly appliedSettings: Record<string, unknown>;
  readonly capabilities: Record<string, unknown>;
  readonly constraintStatus: string | null;
  readonly constraintError: string | null;
  readonly ended: boolean;
  readonly recordingActive: boolean;
  readonly recordingBytes: number;
  readonly deviceLabel: string;
  readonly captureBackendNote: string | null;
}

export interface SourceAudioGraph {
  readonly context: AudioContext;
  readonly sourceNode: MediaStreamAudioSourceNode;
  readonly gainNode: GainNode;
  readonly analyserNode: AnalyserNode;
  readonly processedDestination: MediaStreamAudioDestinationNode;
  readonly processedStream: MediaStream;
  readonly setGain: (gain: number) => void;
  readonly setMonitoring: (enabled: boolean, sinkId: string) => Promise<string | null>;
  readonly setMonitorSinkId: (sinkId: string) => Promise<string | null>;
  readonly dispose: () => void;
}

export interface AudioSourceEntry {
  readonly id: string;
  readonly kind: SourceKind;
  readonly state$: BehaviorSubject<AudioSourceState>;
  readonly meter$: BehaviorSubject<MeterReading>;
  readonly audioTrack: MediaStreamTrack;
  readonly audioStream: MediaStream;
  readonly originalStream: MediaStream;
  readonly graph: SourceAudioGraph;
}

export interface DeviceInventory {
  readonly audioInputs: readonly MediaDeviceInfo[];
  readonly audioOutputs: readonly MediaDeviceInfo[];
  readonly permissionUnlocked: boolean;
  readonly lastUpdatedAt: string | null;
  readonly error: string | null;
}

export interface MimeSupportEntry {
  readonly mimeType: string;
  readonly supported: boolean;
}

export interface ApiSupportMatrix {
  readonly audioContext: boolean;
  readonly audioWorklet: boolean;
  readonly audioContextSetSinkId: boolean;
  readonly htmlMediaElementSetSinkId: boolean;
  readonly selectAudioOutput: boolean;
  readonly showDirectoryPicker: boolean;
  readonly opfs: boolean;
  readonly audioEncoder: boolean;
  readonly mediaRecorder: boolean;
  readonly getDisplayMedia: boolean;
}

export interface CapabilityReport {
  readonly supportedConstraints: Record<string, boolean>;
  readonly mimeTypes: readonly MimeSupportEntry[];
  readonly apis: ApiSupportMatrix;
}

export interface RecordingStem {
  readonly id: string;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly sourceKind: SourceKind;
  readonly fileName: string;
  readonly mimeType: string;
  readonly engine: RecordingEngine;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly stoppedAtIso: string;
  readonly sampleRate: number | null;
  readonly channelCount: number | null;
  readonly bitDepth: WavBitDepth | null;
  readonly audioBitsPerSecond: number | null;
  readonly recordProcessed: boolean;
  readonly gainAtStart: number;
  readonly trackSettings: Record<string, unknown>;
  readonly blob: Blob;
  readonly objectUrl: string;
  readonly savedToDirectory: boolean;
  readonly directoryWriteError: string | null;
}

export interface RecordingSessionRecord {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly stoppedAtIso: string;
  readonly durationMs: number;
  readonly engine: RecordingEngine;
  readonly stems: readonly RecordingStem[];
  readonly manifestJson: string;
  readonly savedManifestToDirectory: boolean;
  readonly manifestWriteError: string | null;
}

export interface SessionManifestStem {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly sourceKind: SourceKind;
  readonly fileName: string;
  readonly mimeType: string;
  readonly engine: RecordingEngine;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly stoppedAtIso: string;
  readonly sampleRate: number | null;
  readonly channelCount: number | null;
  readonly bitDepth: WavBitDepth | null;
  readonly audioBitsPerSecond: number | null;
  readonly recordProcessed: boolean;
  readonly gainAtStart: number;
  readonly trackSettings: Record<string, unknown>;
}

export interface SessionManifest {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly stoppedAtIso: string;
  readonly durationMs: number;
  readonly engine: RecordingEngine;
  readonly stemCount: number;
  readonly stems: readonly SessionManifestStem[];
}

export type TransportStatus = "idle" | "recording" | "paused";

export interface TransportState {
  readonly status: TransportStatus;
  readonly sessionId: string | null;
  readonly startedAtPerfMs: number | null;
  readonly elapsedMs: number;
  readonly activeBytes: number;
  readonly activeTrackCount: number;
  readonly canPause: boolean;
  readonly error: string | null;
}

export interface WritableFileStreamLike {
  write: (data: Blob | string | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
}

export interface FileHandleLike {
  createWritable: () => Promise<WritableFileStreamLike>;
}

export interface DirectoryHandleLike {
  readonly name: string;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>;
}

export interface DirectoryTarget {
  readonly handle: DirectoryHandleLike | null;
  readonly name: string | null;
  readonly error: string | null;
}

export interface SinkIdCapable {
  setSinkId?: (sinkId: string) => Promise<void>;
}

export interface MediaDevicesExtended extends MediaDevices {
  selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
}

export interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
}
