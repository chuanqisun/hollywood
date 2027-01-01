import { BehaviorSubject } from "rxjs";
import { DEFAULT_MIC_DSP, buildMicConstraintFallbacks, buildSystemAudioDisplayOptions } from "../core/audio-constraints";
import {
  buildCameraControlConstraint,
  buildCameraStreamConstraints,
  buildLiveFormatConstraints,
  buildResetCameraConstraints,
  extractCameraControlValues,
  parsePhotoCapabilities,
  type CameraControlKey,
} from "../core/camera-constraints";
import { applyControllerFocusBehavior, buildScreenDisplayMediaOptions } from "../core/screen-options";
import { IDENTITY_TRANSFORM } from "../core/transform";
import type {
  AudioSourceState,
  CameraSourceState,
  CaptureControllerLike,
  MicDspSettings,
  ScreenCaptureOptionsInput,
  ScreenSourceState,
  SourceEntry,
  SourceState,
  SystemAudioOptionsInput,
  VideoContentHint,
} from "../core/types";
import type { AudioEngine } from "./audio-engine";

let nextSourceCounter = 1;

function nextId(prefix: string): string {
  const id = `${prefix}-${nextSourceCounter}`;
  nextSourceCounter += 1;
  return id;
}

export async function openCameraSource(options: {
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly presetId: string;
  readonly requestPtz: boolean;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const constraints = buildCameraStreamConstraints({
    deviceId: options.deviceId,
    presetId: options.presetId,
    requestPtz: options.requestPtz,
  });

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    if (!options.requestPtz) throw err;
    stream = await navigator.mediaDevices.getUserMedia(
      buildCameraStreamConstraints({
        deviceId: options.deviceId,
        presetId: options.presetId,
        requestPtz: false,
      }),
    );
  }

  const track = stream.getVideoTracks()[0];
  if (!track) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error("Camera stream returned no video track.");
  }

  const id = nextId("cam");
  const rawCapabilities = readTrackCapabilities(track);
  const rawSettings = readTrackSettings(track);
  const photoCapabilities = await readPhotoCapabilities(track);

  const state: CameraSourceState = {
    id,
    kind: "camera",
    label: track.label || options.fallbackLabel || `Camera ${nextSourceCounter - 1}`,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities,
    rawSettings,
    deviceId: typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : (options.deviceId ?? ""),
    width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
    height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
    frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
    droppedFrames: 0,
    formatPresetId: options.presetId,
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    controls: extractCameraControlValues(rawSettings),
    photoCapabilities,
    photoSettings: {},
    photoFormat: "image/png",
    photoQuality: 0.92,
    photoApplyTransform: true,
    photoEngine: "auto",
    lastSnapAt: null,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  track.addEventListener("ended", () => {
    const prev = state$.value as CameraSourceState;
    state$.next({ ...prev, ended: true });
    options.onTrackEnded?.(id);
  });

  return { id, kind: "camera", state$, stream };
}

export async function openScreenSource(options: {
  readonly captureOptions: ScreenCaptureOptionsInput;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const controllerCtor = (globalThis as unknown as { CaptureController?: new () => CaptureControllerLike }).CaptureController;
  const controller = typeof controllerCtor === "function" ? new controllerCtor() : null;

  const displayOptions = buildScreenDisplayMediaOptions(options.captureOptions, controller);
  const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions as DisplayMediaStreamOptions);
  applyControllerFocusBehavior(controller, options.captureOptions.focusBehavior);

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error("Display capture returned no video track.");
  }

  const id = nextId("screen");
  const rawCapabilities = readTrackCapabilities(videoTrack);
  const rawSettings = readTrackSettings(videoTrack);
  const hasAudioTrack = stream.getAudioTracks().length > 0;
  const displaySurface = typeof rawSettings?.displaySurface === "string" ? rawSettings.displaySurface : "surface";
  const canControlZoom = Boolean(controller && typeof controller.increaseZoomLevel === "function" && displaySurface === "browser");

  const state: ScreenSourceState = {
    id,
    kind: "screen",
    label: videoTrack.label || `Screen (${displaySurface})`,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities,
    rawSettings,
    displaySurface,
    width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
    height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
    frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
    droppedFrames: 0,
    hasAudioTrack,
    audioMode: hasAudioTrack ? "split" : "video-only",
    contentHint: "",
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    zoomLevel: typeof controller?.zoomLevel === "number" ? controller.zoomLevel : null,
    canControlZoom,
  };

  const state$ = new BehaviorSubject<SourceState>(state);

  if (controller && typeof controller.addEventListener === "function") {
    controller.addEventListener("zoomlevelchange", () => {
      const prev = state$.value as ScreenSourceState;
      state$.next({ ...prev, zoomLevel: typeof controller.zoomLevel === "number" ? controller.zoomLevel : prev.zoomLevel });
    });
  }

  videoTrack.addEventListener("ended", () => {
    const prev = state$.value as ScreenSourceState;
    state$.next({ ...prev, ended: true });
    options.onTrackEnded?.(id);
  });

  return { id, kind: "screen", state$, stream, controller };
}

export async function openMicSource(options: {
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly audioEngine: AudioEngine;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const attempts = buildMicConstraintFallbacks(DEFAULT_MIC_DSP, options.deviceId);
  let stream: MediaStream | null = null;
  let lastError: unknown = null;

  for (const audioConstraints of attempts) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints as MediaTrackConstraints, video: false });
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!stream) {
    throw lastError instanceof Error ? lastError : new Error("Failed to open microphone.");
  }

  const audioTrack = stream.getAudioTracks()[0];
  if (!audioTrack) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error("Microphone returned no audio track.");
  }

  const id = nextId("mic");
  options.audioEngine.attachBranch(id, stream, 1, false);
  const rawCapabilities = readTrackCapabilities(audioTrack);
  const rawSettings = readTrackSettings(audioTrack);

  const state: AudioSourceState = {
    id,
    kind: "mic",
    label: audioTrack.label || options.fallbackLabel || `Microphone ${nextSourceCounter - 1}`,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities,
    rawSettings,
    deviceId: typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : (options.deviceId ?? ""),
    sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : options.audioEngine.getContext().sampleRate,
    channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : 1,
    muted: false,
    gain: 1,
    recordProcessedGain: false,
    monitorEnabled: false,
    monitorSinkId: "",
    dsp: DEFAULT_MIC_DSP,
    clipCount: 0,
    peakDb: -96,
    rmsDb: -96,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  audioTrack.addEventListener("ended", () => {
    const prev = state$.value as AudioSourceState;
    state$.next({ ...prev, ended: true });
    options.onTrackEnded?.(id);
  });

  return { id, kind: "mic", state$, stream };
}

export async function openSystemAudioSource(options: {
  readonly captureOptions: SystemAudioOptionsInput;
  readonly audioEngine: AudioEngine;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const displayOptions = buildSystemAudioDisplayOptions(options.captureOptions);
  const originalStream = await navigator.mediaDevices.getDisplayMedia(displayOptions as DisplayMediaStreamOptions);
  const audioTracks = originalStream.getAudioTracks();

  if (audioTracks.length === 0) {
    for (const t of originalStream.getTracks()) t.stop();
    throw new Error('No audio track shared. Enable "Share system audio" or "Share tab audio" in the browser picker.');
  }

  // Keep originalStream alive (do NOT stop its video track prematurely, which can kill audio in Chromium),
  // and pass an audio-only MediaStream into AudioEngine & recording.
  const audioOnlyStream = new MediaStream(audioTracks);
  const audioTrack = audioTracks[0];
  const id = nextId("sys");
  options.audioEngine.attachBranch(id, audioOnlyStream, 1, false);

  const rawCapabilities = readTrackCapabilities(audioTrack);
  const rawSettings = readTrackSettings(audioTrack);

  const state: AudioSourceState = {
    id,
    kind: "system-audio",
    label: audioTrack.label || "System / App Audio",
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities,
    rawSettings,
    deviceId: "",
    sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : options.audioEngine.getContext().sampleRate,
    channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : 2,
    muted: false,
    gain: 1,
    recordProcessedGain: false,
    monitorEnabled: false,
    monitorSinkId: "",
    dsp: {
      echoCancellation: "false",
      noiseSuppression: false,
      autoGainControl: false,
      voiceIsolation: false,
      channelCount: "auto",
      sampleRate: "auto",
    },
    clipCount: 0,
    peakDb: -96,
    rmsDb: -96,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  const handleEnded = () => {
    const prev = state$.value as AudioSourceState;
    if (prev.ended) return;
    state$.next({ ...prev, ended: true });
    options.onTrackEnded?.(id);
  };
  audioTrack.addEventListener("ended", handleEnded);
  originalStream.getVideoTracks()[0]?.addEventListener("ended", handleEnded);

  return { id, kind: "system-audio", state$, stream: audioOnlyStream, originalStream };
}

export async function applyCameraControlValue(entry: SourceEntry, key: CameraControlKey, value: string | number | boolean): Promise<void> {
  const track = entry.stream.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "camera") return;

  const constraint = buildCameraControlConstraint(key, value, prev.rawCapabilities);
  try {
    await track.applyConstraints({ advanced: [constraint as MediaTrackConstraintSet] });
    const updatedSettings = readTrackSettings(track);
    entry.state$.next({
      ...prev,
      error: null,
      rawSettings: updatedSettings,
      controls: {
        ...prev.controls,
        ...extractCameraControlValues(updatedSettings),
        [key]: constraint[key],
      },
    });
  } catch (err) {
    entry.state$.next({ ...prev, error: `Control ${key} failed: ${formatErr(err)}` });
  }
}

export async function resetCameraHardwareControls(entry: SourceEntry): Promise<void> {
  const track = entry.stream.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "camera") return;

  const reset = buildResetCameraConstraints(prev.rawCapabilities);
  if (Object.keys(reset).length === 0) return;

  try {
    await track.applyConstraints({ advanced: [reset as MediaTrackConstraintSet] });
    const updatedSettings = readTrackSettings(track);
    entry.state$.next({
      ...prev,
      error: null,
      rawSettings: updatedSettings,
      controls: extractCameraControlValues(updatedSettings),
    });
  } catch (err) {
    entry.state$.next({ ...prev, error: `Reset failed: ${formatErr(err)}` });
  }
}

export async function applyCameraFormatPreset(entry: SourceEntry, presetId: string): Promise<void> {
  const track = entry.stream.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "camera") return;

  try {
    const constraints = buildLiveFormatConstraints(presetId);
    if (Object.keys(constraints).length > 0) {
      await track.applyConstraints(constraints);
    }
    const updatedSettings = readTrackSettings(track);
    const updatedCaps = readTrackCapabilities(track);
    entry.state$.next({
      ...prev,
      error: null,
      formatPresetId: presetId,
      rawCapabilities: updatedCaps,
      rawSettings: updatedSettings,
      width: typeof updatedSettings?.width === "number" ? updatedSettings.width : prev.width,
      height: typeof updatedSettings?.height === "number" ? updatedSettings.height : prev.height,
      frameRate: typeof updatedSettings?.frameRate === "number" ? Math.round(updatedSettings.frameRate) : prev.frameRate,
    });
  } catch (err) {
    entry.state$.next({ ...prev, error: `Format switch failed: ${formatErr(err)}` });
  }
}

export function applyScreenContentHint(entry: SourceEntry, hint: VideoContentHint): void {
  const track = entry.stream.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "screen") return;
  try {
    track.contentHint = hint;
  } catch {
    // ignore if unsupported
  }
  entry.state$.next({ ...prev, contentHint: hint });
}

export async function applyMicDspSettings(entry: SourceEntry, nextDsp: MicDspSettings): Promise<void> {
  const track = entry.stream.getAudioTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "mic") return;

  const attempts = buildMicConstraintFallbacks(nextDsp);
  let applied = false;
  let lastError: unknown = null;

  for (const constraints of attempts) {
    try {
      await track.applyConstraints(constraints as MediaTrackConstraints);
      applied = true;
      break;
    } catch (err) {
      lastError = err;
    }
  }

  const updatedSettings = readTrackSettings(track);
  entry.state$.next({
    ...prev,
    dsp: nextDsp,
    rawSettings: updatedSettings,
    sampleRate: typeof updatedSettings?.sampleRate === "number" ? updatedSettings.sampleRate : prev.sampleRate,
    channelCount: typeof updatedSettings?.channelCount === "number" ? updatedSettings.channelCount : prev.channelCount,
    error: applied ? null : `Audio constraint fallback failed: ${formatErr(lastError)}`,
  });
}

export function stopSourceEntry(entry: SourceEntry, audioEngine: AudioEngine): void {
  audioEngine.detachBranch(entry.id);
  for (const track of entry.stream.getTracks()) {
    track.stop();
  }
  if (entry.originalStream) {
    for (const track of entry.originalStream.getTracks()) {
      track.stop();
    }
  }
}

function readTrackCapabilities(track: MediaStreamTrack): Record<string, unknown> | null {
  try {
    const capTrack = track as unknown as { getCapabilities?: () => Record<string, unknown> };
    if (typeof capTrack.getCapabilities !== "function") return null;
    return capTrack.getCapabilities() ?? null;
  } catch {
    return null;
  }
}

function readTrackSettings(track: MediaStreamTrack): Record<string, unknown> | null {
  try {
    return (track.getSettings() as Record<string, unknown>) ?? null;
  } catch {
    return null;
  }
}

async function readPhotoCapabilities(track: MediaStreamTrack) {
  const icCtor = (globalThis as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { getPhotoCapabilities?: () => Promise<Record<string, unknown>> } })
    .ImageCapture;
  if (typeof icCtor !== "function") return null;
  try {
    const ic = new icCtor(track);
    if (typeof ic.getPhotoCapabilities !== "function") return null;
    const raw = await ic.getPhotoCapabilities();
    return parsePhotoCapabilities(raw);
  } catch {
    return null;
  }
}

function formatErr(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}
