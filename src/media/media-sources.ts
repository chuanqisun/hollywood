import { BehaviorSubject } from "rxjs";
import { DEFAULT_MIC_DSP, DEFAULT_SYSTEM_AUDIO_OPTIONS, buildMicConstraintFallbacks, buildSystemAudioDisplayOptions } from "../core/audio-constraints";
import {
  buildCameraControlConstraint,
  buildCameraDimensionConstraints,
  buildCameraStreamConstraints,
  buildResetCameraConstraints,
  doesTrackMatchDimensions,
  extractCameraControlValues,
  parsePhotoCapabilities,
  type CameraControlKey,
} from "../core/camera-constraints";
import { splitDisplayStreamTracks } from "../core/display-split";
import { applyControllerFocusBehavior, buildScreenDisplayMediaOptions } from "../core/screen-options";
import { IDENTITY_TRANSFORM } from "../core/transform";
import type {
  AudioSourceState,
  CameraSourceState,
  CaptureControllerLike,
  MicDspSettings,
  RecordingDefaults,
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
  readonly requestPtz: boolean;
  readonly defaults: RecordingDefaults;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const stream = await acquireCameraStream({
    deviceId: options.deviceId,
    width: 1920,
    height: 1080,
    requestPtz: options.requestPtz,
  });

  const track = stream.getVideoTracks()[0];
  if (!track) {
    stopStreamTracks(stream);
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
    requestPtz: options.requestPtz,
    width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
    height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
    frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
    droppedFrames: 0,
    pausePreviewOnRec: false,
    videoMimeType: options.defaults.videoMimeType,
    videoBitsPerSecond: options.defaults.videoBitsPerSecond,
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    controls: extractCameraControlValues(rawSettings),
    photoCapabilities,
    photoSettings: {},
    photoFormat: "image/jpeg",
    photoQuality: 0.92,
    photoApplyTransform: true,
    photoEngine: "auto",
    lastSnapAt: null,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  const stream$ = new BehaviorSubject<MediaStream>(stream);
  bindCameraTrackEnded(track, stream$, state$, id, options.onTrackEnded);

  return { id, kind: "camera", state$, stream$ };
}

export async function switchCameraDeviceOrPtz(
  entry: SourceEntry,
  options: { readonly deviceId: string; readonly requestPtz: boolean; readonly onTrackEnded?: (sourceId: string) => void },
): Promise<void> {
  const prev = entry.state$.value;
  if (prev.kind !== "camera") return;

  try {
    const newStream = await acquireCameraStream({
      deviceId: options.deviceId || undefined,
      width: prev.width || 1920,
      height: prev.height || 1080,
      frameRate: prev.frameRate || undefined,
      requestPtz: options.requestPtz,
    });
    const newTrack = newStream.getVideoTracks()[0];
    if (!newTrack) {
      stopStreamTracks(newStream);
      throw new Error("Selected camera returned no video track.");
    }

    const oldStream = entry.stream$.value;
    entry.stream$.next(newStream);
    stopStreamTracks(oldStream);

    const rawCapabilities = readTrackCapabilities(newTrack);
    const rawSettings = readTrackSettings(newTrack);
    const photoCapabilities = await readPhotoCapabilities(newTrack);
    bindCameraTrackEnded(newTrack, entry.stream$, entry.state$, entry.id, options.onTrackEnded);

    entry.state$.next({
      ...prev,
      label: newTrack.label || prev.label,
      ended: false,
      error: null,
      deviceId: typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : options.deviceId,
      requestPtz: options.requestPtz,
      width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
      height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
      frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
      droppedFrames: 0,
      rawCapabilities,
      rawSettings,
      controls: extractCameraControlValues(rawSettings),
      photoCapabilities,
    });
  } catch (err) {
    entry.state$.next({ ...prev, error: `Camera switch failed: ${formatErr(err)}` });
  }
}

export async function applyCameraDimensions(
  entry: SourceEntry,
  options: { readonly width: number; readonly height: number; readonly frameRate?: number; readonly onTrackEnded?: (sourceId: string) => void },
): Promise<void> {
  const prev = entry.state$.value;
  if (prev.kind !== "camera") return;

  const track = entry.stream$.value.getVideoTracks()[0];
  if (!track) return;

  const targetW = Math.max(160, Math.round(options.width));
  const targetH = Math.max(120, Math.round(options.height));
  const targetFps = options.frameRate && options.frameRate > 0 ? Math.round(options.frameRate) : undefined;

  // 1. Try in-place applyConstraints (exact, then ideal)
  try {
    await track.applyConstraints(buildCameraDimensionConstraints({ width: targetW, height: targetH, frameRate: targetFps, exact: true }));
  } catch {
    try {
      await track.applyConstraints(buildCameraDimensionConstraints({ width: targetW, height: targetH, frameRate: targetFps, exact: false }));
    } catch {
      // Will fall through to re-open check below
    }
  }

  let updatedSettings = readTrackSettings(track);
  let activeTrack = track;

  // 2. Linux V4L2 / UVC webcams (e.g. Logitech BRIO) often ignore resolution changes via applyConstraints
  //    on an already-open track; transparently re-open the same deviceId to negotiate the new UVC mode.
  if (!doesTrackMatchDimensions(updatedSettings, targetW, targetH) && prev.deviceId) {
    try {
      const oldStream = entry.stream$.value;
      // Some V4L2 drivers reject opening a second mode while the first track holds the device open;
      // try opening directly first, and if busy, release and re-open cleanly.
      let newStream: MediaStream | null = null;
      try {
        newStream = await acquireCameraStream({
          deviceId: prev.deviceId,
          width: targetW,
          height: targetH,
          frameRate: targetFps,
          exactDimensions: true,
          requestPtz: prev.requestPtz,
        });
      } catch {
        stopStreamTracks(oldStream);
        newStream = await acquireCameraStream({
          deviceId: prev.deviceId,
          width: targetW,
          height: targetH,
          frameRate: targetFps,
          exactDimensions: false,
          requestPtz: prev.requestPtz,
        });
      }

      const newTrack = newStream.getVideoTracks()[0];
      if (newTrack) {
        entry.stream$.next(newStream);
        if (oldStream !== newStream) stopStreamTracks(oldStream);
        activeTrack = newTrack;
        updatedSettings = readTrackSettings(newTrack);
        bindCameraTrackEnded(newTrack, entry.stream$, entry.state$, entry.id, options.onTrackEnded);
      }
    } catch (err) {
      entry.state$.next({ ...prev, error: `Could not switch to ${targetW}×${targetH}: ${formatErr(err)}` });
      return;
    }
  }

  const updatedCaps = readTrackCapabilities(activeTrack);
  const photoCapabilities = await readPhotoCapabilities(activeTrack);
  const actualW = typeof updatedSettings?.width === "number" ? updatedSettings.width : prev.width;
  const actualH = typeof updatedSettings?.height === "number" ? updatedSettings.height : prev.height;
  const actualFps = typeof updatedSettings?.frameRate === "number" ? Math.round(updatedSettings.frameRate) : prev.frameRate;

  entry.state$.next({
    ...prev,
    ended: false,
    error: actualW === targetW && actualH === targetH ? null : `Camera negotiated ${actualW}×${actualH} (closest supported to ${targetW}×${targetH})`,
    width: actualW,
    height: actualH,
    frameRate: actualFps,
    droppedFrames: 0,
    rawCapabilities: updatedCaps,
    rawSettings: updatedSettings,
    controls: extractCameraControlValues(updatedSettings),
    photoCapabilities,
  });
}

export async function openScreenSource(options: {
  readonly captureOptions: ScreenCaptureOptionsInput;
  readonly audioEngine: AudioEngine;
  readonly defaults: RecordingDefaults;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<{ readonly screenEntry: SourceEntry; readonly audioEntry: SourceEntry | null }> {
  const { stream: rawStream, controller } = await acquireScreenStream(options.captureOptions);
  const rawVideoTrack = rawStream.getVideoTracks()[0];
  const rawSettings = rawVideoTrack ? readTrackSettings(rawVideoTrack) : null;
  const displaySurface = typeof rawSettings?.displaySurface === "string" ? rawSettings.displaySurface : "surface";

  let split;
  try {
    split = splitDisplayStreamTracks(rawStream, displaySurface);
  } catch (err) {
    stopStreamTracks(rawStream);
    throw err;
  }

  const videoOnlyStream = new MediaStream([split.videoTrack]);
  const screenId = nextId("screen");
  const rawCapabilities = readTrackCapabilities(split.videoTrack);
  const canControlZoom = Boolean(controller && typeof controller.increaseZoomLevel === "function" && displaySurface === "browser");

  const screenState: ScreenSourceState = {
    id: screenId,
    kind: "screen",
    label: split.screenLabel,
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
    pausePreviewOnRec: false,
    captureOptions: options.captureOptions,
    videoMimeType: options.defaults.videoMimeType,
    videoBitsPerSecond: options.defaults.videoBitsPerSecond,
    contentHint: "",
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    photoFormat: "image/png",
    zoomLevel: typeof controller?.zoomLevel === "number" ? controller.zoomLevel : null,
    canControlZoom,
  };

  const screenState$ = new BehaviorSubject<SourceState>(screenState);
  const screenStream$ = new BehaviorSubject<MediaStream>(videoOnlyStream);
  bindScreenListeners(split.videoTrack, controller, screenStream$, screenState$, screenId, options.onTrackEnded);
  const screenEntry: SourceEntry = { id: screenId, kind: "screen", state$: screenState$, stream$: screenStream$, controller };

  let audioEntry: SourceEntry | null = null;
  if (split.audioTrack && split.audioLabel) {
    audioEntry = createDisplayAudioEntry({
      audioTrack: split.audioTrack,
      label: split.audioLabel,
      captureOptions: {
        systemAudio: options.captureOptions.systemAudio,
        windowAudio: options.captureOptions.windowAudio,
        suppressLocalAudioPlayback: options.captureOptions.suppressLocalAudioPlayback,
        restrictOwnAudio: options.captureOptions.restrictOwnAudio,
      },
      audioEngine: options.audioEngine,
      defaults: options.defaults,
      onTrackEnded: options.onTrackEnded,
    });
  }

  return { screenEntry, audioEntry };
}

export async function recaptureScreenSource(
  entry: SourceEntry,
  options: {
    readonly captureOptions: ScreenCaptureOptionsInput;
    readonly audioEngine: AudioEngine;
    readonly defaults: RecordingDefaults;
    readonly onTrackEnded?: (sourceId: string) => void;
  },
): Promise<{ readonly newAudioEntry: SourceEntry | null }> {
  const prev = entry.state$.value;
  if (prev.kind !== "screen") return { newAudioEntry: null };

  const { stream: rawStream, controller: newController } = await acquireScreenStream(options.captureOptions);
  const rawVideoTrack = rawStream.getVideoTracks()[0];
  const rawSettings = rawVideoTrack ? readTrackSettings(rawVideoTrack) : null;
  const displaySurface = typeof rawSettings?.displaySurface === "string" ? rawSettings.displaySurface : "surface";

  let split;
  try {
    split = splitDisplayStreamTracks(rawStream, displaySurface);
  } catch (err) {
    stopStreamTracks(rawStream);
    throw err;
  }

  const newVideoStream = new MediaStream([split.videoTrack]);
  const oldStream = entry.stream$.value;
  entry.controller = newController;
  entry.stream$.next(newVideoStream);
  stopStreamTracks(oldStream);

  const rawCapabilities = readTrackCapabilities(split.videoTrack);
  const canControlZoom = Boolean(newController && typeof newController.increaseZoomLevel === "function" && displaySurface === "browser");

  bindScreenListeners(split.videoTrack, newController, entry.stream$, entry.state$, entry.id, options.onTrackEnded);

  entry.state$.next({
    ...prev,
    label: split.screenLabel,
    ended: false,
    error: null,
    captureOptions: options.captureOptions,
    displaySurface,
    width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
    height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
    frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
    droppedFrames: 0,
    zoomLevel: typeof newController?.zoomLevel === "number" ? newController.zoomLevel : null,
    canControlZoom,
    rawCapabilities,
    rawSettings,
  });

  let newAudioEntry: SourceEntry | null = null;
  if (split.audioTrack && split.audioLabel) {
    newAudioEntry = createDisplayAudioEntry({
      audioTrack: split.audioTrack,
      label: split.audioLabel,
      captureOptions: {
        systemAudio: options.captureOptions.systemAudio,
        windowAudio: options.captureOptions.windowAudio,
        suppressLocalAudioPlayback: options.captureOptions.suppressLocalAudioPlayback,
        restrictOwnAudio: options.captureOptions.restrictOwnAudio,
      },
      audioEngine: options.audioEngine,
      defaults: options.defaults,
      onTrackEnded: options.onTrackEnded,
    });
  }

  return { newAudioEntry };
}

export async function openMicSource(options: {
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly audioEngine: AudioEngine;
  readonly defaults: RecordingDefaults;
  readonly onTrackEnded?: (sourceId: string) => void;
}): Promise<SourceEntry> {
  const stream = await acquireMicStream(DEFAULT_MIC_DSP, options.deviceId);
  const audioTrack = stream.getAudioTracks()[0];
  if (!audioTrack) {
    stopStreamTracks(stream);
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
    audioEngine: options.defaults.audioEngine,
    audioMimeType: options.defaults.audioMimeType,
    audioBitsPerSecond: options.defaults.audioBitsPerSecond,
    dsp: DEFAULT_MIC_DSP,
    clipCount: 0,
    peakDb: -96,
    rmsDb: -96,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  const stream$ = new BehaviorSubject<MediaStream>(stream);
  bindAudioTrackEnded(audioTrack, stream$, state$, id, options.onTrackEnded);

  return { id, kind: "mic", state$, stream$ };
}

export async function switchMicDevice(
  entry: SourceEntry,
  deviceId: string,
  audioEngine: AudioEngine,
  onTrackEnded?: (sourceId: string) => void,
): Promise<void> {
  const prev = entry.state$.value;
  if (prev.kind !== "mic") return;

  try {
    const newStream = await acquireMicStream(prev.dsp, deviceId || undefined);
    const audioTrack = newStream.getAudioTracks()[0];
    if (!audioTrack) {
      stopStreamTracks(newStream);
      throw new Error("Selected microphone returned no audio track.");
    }

    const oldStream = entry.stream$.value;
    entry.stream$.next(newStream);
    const branch = audioEngine.attachBranch(entry.id, newStream, prev.gain, prev.muted);
    if (prev.monitorEnabled) {
      void branch.setMonitor(true, prev.monitorSinkId);
    }
    stopStreamTracks(oldStream);

    const rawCapabilities = readTrackCapabilities(audioTrack);
    const rawSettings = readTrackSettings(audioTrack);
    bindAudioTrackEnded(audioTrack, entry.stream$, entry.state$, entry.id, onTrackEnded);

    entry.state$.next({
      ...prev,
      label: audioTrack.label || prev.label,
      ended: false,
      error: null,
      deviceId: typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : deviceId,
      sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
      channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : prev.channelCount,
      rawCapabilities,
      rawSettings,
    });
  } catch (err) {
    entry.state$.next({ ...prev, error: `Mic switch failed: ${formatErr(err)}` });
  }
}

export async function recaptureSystemAudioSource(
  entry: SourceEntry,
  nextOptions: SystemAudioOptionsInput,
  audioEngine: AudioEngine,
  onTrackEnded?: (sourceId: string) => void,
): Promise<void> {
  const prev = entry.state$.value;
  if (prev.kind !== "system-audio") return;

  const { audioOnlyStream, audioTrack } = await acquireSystemAudioStream(nextOptions);
  const oldStream = entry.stream$.value;

  entry.stream$.next(audioOnlyStream);
  const branch = audioEngine.attachBranch(entry.id, audioOnlyStream, prev.gain, prev.muted);
  if (prev.monitorEnabled) {
    void branch.setMonitor(true, prev.monitorSinkId);
  }

  stopStreamTracks(oldStream);

  const rawCapabilities = readTrackCapabilities(audioTrack);
  const rawSettings = readTrackSettings(audioTrack);
  bindAudioTrackEnded(audioTrack, entry.stream$, entry.state$, entry.id, onTrackEnded);

  entry.state$.next({
    ...prev,
    label: audioTrack.label || prev.label,
    ended: false,
    error: null,
    systemAudioOptions: nextOptions,
    sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
    channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : prev.channelCount,
    rawCapabilities,
    rawSettings,
  });
}

const pendingCameraConstraints = new Map<string, { inFlight: boolean; pending: Record<string, unknown> | null }>();

export async function applyCameraControlValue(entry: SourceEntry, key: CameraControlKey, value: string | number | boolean): Promise<void> {
  const prev = entry.state$.value;
  if (prev.kind !== "camera") return;

  const constraint = buildCameraControlConstraint(key, value, prev.rawCapabilities);
  // Optimistic UI update so vertical slider feels instant while hardware settles
  entry.state$.next({
    ...prev,
    error: null,
    controls: {
      ...prev.controls,
      ...constraint,
    },
  });

  let queue = pendingCameraConstraints.get(entry.id);
  if (!queue) {
    queue = { inFlight: false, pending: null };
    pendingCameraConstraints.set(entry.id, queue);
  }
  queue.pending = { ...(queue.pending ?? {}), ...constraint };

  if (queue.inFlight) return;
  queue.inFlight = true;

  try {
    while (queue.pending) {
      const batch = queue.pending;
      queue.pending = null;
      const track = entry.stream$.value.getVideoTracks()[0];
      const latest = entry.state$.value;
      if (!track || latest.kind !== "camera") break;

      try {
        await track.applyConstraints({ advanced: [batch as MediaTrackConstraintSet] });
        const updatedSettings = readTrackSettings(track);
        const current = entry.state$.value;
        if (current.kind === "camera") {
          entry.state$.next({
            ...current,
            error: null,
            rawSettings: updatedSettings,
            controls: {
              ...current.controls,
              ...extractCameraControlValues(updatedSettings),
              ...(queue.pending ?? {}),
            },
          });
        }
      } catch (err) {
        const current = entry.state$.value;
        if (current.kind === "camera") {
          entry.state$.next({ ...current, error: `Control ${key} failed: ${formatErr(err)}` });
        }
      }
    }
  } finally {
    queue.inFlight = false;
    if (!queue.pending) {
      pendingCameraConstraints.delete(entry.id);
    }
  }
}

export function refreshCameraTrackSettings(entry: SourceEntry): void {
  const track = entry.stream$.value.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "camera") return;
  const updatedSettings = readTrackSettings(track);
  if (!updatedSettings) return;
  const nextControls = extractCameraControlValues(updatedSettings);
  entry.state$.next({
    ...prev,
    rawSettings: updatedSettings,
    controls: {
      ...prev.controls,
      ...nextControls,
    },
  });
}

export async function resetCameraHardwareControls(entry: SourceEntry): Promise<void> {
  const track = entry.stream$.value.getVideoTracks()[0];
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

export function applyScreenContentHint(entry: SourceEntry, hint: VideoContentHint): void {
  const track = entry.stream$.value.getVideoTracks()[0];
  const prev = entry.state$.value;
  if (!track || prev.kind !== "screen") return;
  try {
    track.contentHint = hint;
  } catch {
    // ignore
  }
  entry.state$.next({ ...prev, contentHint: hint });
}

export async function applyMicDspSettings(entry: SourceEntry, nextDsp: MicDspSettings): Promise<void> {
  const track = entry.stream$.value.getAudioTracks()[0];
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
  stopStreamTracks(entry.stream$.value);
}

function createDisplayAudioEntry(options: {
  readonly audioTrack: MediaStreamTrack;
  readonly label: string;
  readonly captureOptions: SystemAudioOptionsInput;
  readonly audioEngine: AudioEngine;
  readonly defaults: RecordingDefaults;
  readonly onTrackEnded?: (sourceId: string) => void;
}): SourceEntry {
  const id = nextId("audio");
  const audioOnlyStream = new MediaStream([options.audioTrack]);
  options.audioEngine.attachBranch(id, audioOnlyStream, 1, false);
  const rawCapabilities = readTrackCapabilities(options.audioTrack);
  const rawSettings = readTrackSettings(options.audioTrack);

  const state: AudioSourceState = {
    id,
    kind: "system-audio",
    label: options.label,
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
    audioEngine: options.defaults.audioEngine,
    audioMimeType: options.defaults.audioMimeType,
    audioBitsPerSecond: options.defaults.audioBitsPerSecond,
    dsp: {
      echoCancellation: "false",
      noiseSuppression: false,
      autoGainControl: false,
      voiceIsolation: false,
      channelCount: "auto",
      sampleRate: "auto",
    },
    systemAudioOptions: options.captureOptions ?? DEFAULT_SYSTEM_AUDIO_OPTIONS,
    clipCount: 0,
    peakDb: -96,
    rmsDb: -96,
  };

  const state$ = new BehaviorSubject<SourceState>(state);
  const stream$ = new BehaviorSubject<MediaStream>(audioOnlyStream);
  bindAudioTrackEnded(options.audioTrack, stream$, state$, id, options.onTrackEnded);

  return { id, kind: "system-audio", state$, stream$ };
}

async function acquireCameraStream(options: {
  readonly deviceId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  readonly exactDimensions?: boolean;
  readonly requestPtz: boolean;
}): Promise<MediaStream> {
  const primary = buildCameraStreamConstraints(options);
  try {
    return await navigator.mediaDevices.getUserMedia(primary);
  } catch (err) {
    if (options.requestPtz) {
      try {
        return await navigator.mediaDevices.getUserMedia(buildCameraStreamConstraints({ ...options, requestPtz: false }));
      } catch {
        // Fall through
      }
    }
    if (options.exactDimensions) {
      return navigator.mediaDevices.getUserMedia(buildCameraStreamConstraints({ ...options, exactDimensions: false, requestPtz: false }));
    }
    throw err;
  }
}

async function acquireScreenStream(captureOptions: ScreenCaptureOptionsInput): Promise<{ stream: MediaStream; controller: CaptureControllerLike | null }> {
  const controllerCtor = (globalThis as unknown as { CaptureController?: new () => CaptureControllerLike }).CaptureController;
  const controller = typeof controllerCtor === "function" ? new controllerCtor() : null;
  const displayOptions = buildScreenDisplayMediaOptions(captureOptions, controller);
  const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions as DisplayMediaStreamOptions);
  applyControllerFocusBehavior(controller, captureOptions.focusBehavior);
  return { stream, controller };
}

async function acquireMicStream(dsp: MicDspSettings, deviceId?: string): Promise<MediaStream> {
  const attempts = buildMicConstraintFallbacks(dsp, deviceId);
  let lastError: unknown = null;
  for (const audioConstraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints as MediaTrackConstraints, video: false });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to open microphone.");
}

async function acquireSystemAudioStream(captureOptions: SystemAudioOptionsInput): Promise<{ audioOnlyStream: MediaStream; audioTrack: MediaStreamTrack }> {
  const displayOptions = buildSystemAudioDisplayOptions(captureOptions);
  const rawStream = await navigator.mediaDevices.getDisplayMedia(displayOptions as DisplayMediaStreamOptions);
  const audioTracks = rawStream.getAudioTracks();
  if (audioTracks.length === 0) {
    stopStreamTracks(rawStream);
    throw new Error('No audio track shared. Enable "Share tab audio" or "Share system audio" in the browser picker.');
  }
  for (const videoTrack of rawStream.getVideoTracks()) {
    videoTrack.stop();
  }
  const audioOnlyStream = new MediaStream([audioTracks[0]]);
  return { audioOnlyStream, audioTrack: audioTracks[0] };
}

function bindCameraTrackEnded(
  track: MediaStreamTrack,
  stream$: BehaviorSubject<MediaStream>,
  state$: BehaviorSubject<SourceState>,
  id: string,
  onTrackEnded?: (sourceId: string) => void,
): void {
  const owningStream = stream$.value;
  track.addEventListener("ended", () => {
    if (stream$.value !== owningStream) return; // Ignore ended event from replaced stream
    const prev = state$.value;
    state$.next({ ...prev, ended: true });
    onTrackEnded?.(id);
  });
}

function bindScreenListeners(
  videoTrack: MediaStreamTrack,
  controller: CaptureControllerLike | null,
  stream$: BehaviorSubject<MediaStream>,
  state$: BehaviorSubject<SourceState>,
  id: string,
  onTrackEnded?: (sourceId: string) => void,
): void {
  const owningStream = stream$.value;
  if (controller && typeof controller.addEventListener === "function") {
    controller.addEventListener("zoomlevelchange", () => {
      if (stream$.value !== owningStream) return;
      const prev = state$.value as ScreenSourceState;
      state$.next({ ...prev, zoomLevel: typeof controller.zoomLevel === "number" ? controller.zoomLevel : prev.zoomLevel });
    });
  }
  videoTrack.addEventListener("ended", () => {
    if (stream$.value !== owningStream) return;
    const prev = state$.value;
    state$.next({ ...prev, ended: true });
    onTrackEnded?.(id);
  });
}

function bindAudioTrackEnded(
  track: MediaStreamTrack,
  stream$: BehaviorSubject<MediaStream>,
  state$: BehaviorSubject<SourceState>,
  id: string,
  onTrackEnded?: (sourceId: string) => void,
): void {
  const owningStream = stream$.value;
  track.addEventListener("ended", () => {
    if (stream$.value !== owningStream) return;
    const prev = state$.value;
    state$.next({ ...prev, ended: true });
    onTrackEnded?.(id);
  });
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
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
