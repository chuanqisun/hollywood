import { BehaviorSubject } from "rxjs";
import {
  DEFAULT_MIC_CONSTRAINTS,
  buildDisplayMediaOptions,
  buildMicTrackConstraints,
  extractSafeTrackCapabilities,
  extractSafeTrackSettings,
} from "./audio-constraints";
import { createSourceAudioGraph, ensureAudioContextRunning } from "./audio-graph";
import { INITIAL_METER_READING } from "./audio-meter";
import type { AudioSourceEntry, AudioSourceState, DisplayCaptureOptions, MicConstraintSettings } from "./types";

let nextSourceCounter = 1;

export interface CreateMicSourceParams {
  readonly deviceId: string;
  readonly deviceLabelHint?: string;
  readonly initialConstraints?: Partial<MicConstraintSettings>;
  readonly supportedConstraints: Record<string, boolean>;
}

export async function createMicSource(params: CreateMicSourceParams): Promise<AudioSourceEntry> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("navigator.mediaDevices.getUserMedia is not available in this browser.");
  }

  const settings: MicConstraintSettings = {
    ...DEFAULT_MIC_CONSTRAINTS,
    ...params.initialConstraints,
    deviceId: params.deviceId,
  };

  const { stream, statusNote } = await requestMicStreamWithFallback(settings, params.supportedConstraints);
  const audioTrack = stream.getAudioTracks()[0];
  if (!audioTrack) {
    stopAllTracks(stream);
    throw new Error("Microphone stream did not contain an audio track.");
  }

  const id = `mic-${nextSourceCounter++}`;
  const audioStream = new MediaStream([audioTrack]);
  const graph = createSourceAudioGraph(audioStream, 1);
  await ensureAudioContextRunning(graph.context).catch(() => {});

  const appliedSettings = extractSafeTrackSettings(audioTrack);
  const capabilities = extractSafeTrackCapabilities(audioTrack);
  const deviceLabel = audioTrack.label || params.deviceLabelHint || `Microphone ${nextSourceCounter - 1}`;

  const initialState: AudioSourceState = {
    label: deviceLabel,
    kind: "mic",
    armed: true,
    muted: false,
    gain: 1,
    recordProcessed: false,
    monitoring: false,
    monitorSinkId: "",
    constraints: syncSettingsFromTrack(settings, appliedSettings),
    displayOptions: null,
    appliedSettings,
    capabilities,
    constraintStatus: statusNote,
    constraintError: null,
    ended: audioTrack.readyState === "ended",
    recordingActive: false,
    recordingBytes: 0,
    deviceLabel,
    captureBackendNote: null,
  };

  const state$ = new BehaviorSubject<AudioSourceState>(initialState);
  const meter$ = new BehaviorSubject(INITIAL_METER_READING);

  const handleEnded = () => {
    void graph.setMonitoring(false, "");
    state$.next({
      ...state$.value,
      ended: true,
      monitoring: false,
      armed: false,
    });
  };
  audioTrack.addEventListener("ended", handleEnded);

  return {
    id,
    kind: "mic",
    state$,
    meter$,
    audioTrack,
    audioStream,
    originalStream: stream,
    graph,
  };
}

export async function createDisplayAudioSource(options: DisplayCaptureOptions): Promise<AudioSourceEntry> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("navigator.mediaDevices.getDisplayMedia is not supported in this browser.");
  }

  const displayOptions = buildDisplayMediaOptions(options);
  let originalStream: MediaStream;

  try {
    originalStream = await navigator.mediaDevices.getDisplayMedia(displayOptions as DisplayMediaStreamOptions);
  } catch (error) {
    if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError")) {
      throw new Error("Display capture was cancelled or denied.");
    }
    throw error;
  }

  const audioTracks = originalStream.getAudioTracks();
  if (audioTracks.length === 0) {
    stopAllTracks(originalStream);
    throw new Error("No audio track was captured from the shared surface. Re-open the picker and enable 'Share tab audio' or 'Share system audio'.");
  }

  // IMPORTANT: Do NOT stop originalStream's video tracks here — stopping the video track
  // prematurely terminates the entire display capture in several browsers. Instead we keep
  // originalStream intact (ignoring video) and meter/record from an audio-only MediaStream.
  const audioTrack = audioTracks[0];
  const id = `display-${nextSourceCounter++}`;
  const audioStream = new MediaStream([audioTrack]);
  const graph = createSourceAudioGraph(audioStream, 1);
  await ensureAudioContextRunning(graph.context).catch(() => {});

  const appliedSettings = extractSafeTrackSettings(audioTrack);
  const capabilities = extractSafeTrackCapabilities(audioTrack);
  const videoLabel = originalStream.getVideoTracks()[0]?.label;
  const surfaceLabel = audioTrack.label || videoLabel || `System / Tab Audio ${nextSourceCounter - 1}`;

  const initialState: AudioSourceState = {
    label: surfaceLabel,
    kind: "display",
    armed: true,
    muted: false,
    gain: 1,
    recordProcessed: false,
    monitoring: false,
    monitorSinkId: "",
    constraints: { ...DEFAULT_MIC_CONSTRAINTS },
    displayOptions: { ...options },
    appliedSettings,
    capabilities,
    constraintStatus: null,
    constraintError: null,
    ended: audioTrack.readyState === "ended",
    recordingActive: false,
    recordingBytes: 0,
    deviceLabel: surfaceLabel,
    captureBackendNote: null,
  };

  const state$ = new BehaviorSubject<AudioSourceState>(initialState);
  const meter$ = new BehaviorSubject(INITIAL_METER_READING);

  const handleEnded = () => {
    if (state$.value.ended) return;
    void graph.setMonitoring(false, "");
    stopAllTracks(originalStream);
    state$.next({
      ...state$.value,
      ended: true,
      monitoring: false,
      armed: false,
      constraintStatus: "Browser sharing session ended.",
    });
  };

  audioTrack.addEventListener("ended", handleEnded);
  for (const videoTrack of originalStream.getVideoTracks()) {
    videoTrack.addEventListener("ended", handleEnded);
  }

  return {
    id,
    kind: "display",
    state$,
    meter$,
    audioTrack,
    audioStream,
    originalStream,
    graph,
  };
}

export function disposeAudioSource(entry: AudioSourceEntry): void {
  entry.graph.dispose();
  stopAllTracks(entry.originalStream);
  stopAllTracks(entry.audioStream);
  entry.state$.complete();
  entry.meter$.complete();
}

async function requestMicStreamWithFallback(
  settings: MicConstraintSettings,
  supported: Record<string, boolean>,
): Promise<{ stream: MediaStream; statusNote: string | null }> {
  const attempts: Array<{ note: string | null; constraints: MediaTrackConstraints }> = [
    {
      note: null,
      constraints: buildMicTrackConstraints(settings, { supported }),
    },
    {
      note: "Opened mic with core constraints fallback (browser rejected extended constraint options).",
      constraints: buildMicTrackConstraints(settings, { supported, fallbackBooleanEcho: true, omitExtendedKeys: true }),
    },
    {
      note: "Opened mic with minimal device constraint fallback.",
      constraints: settings.deviceId ? { deviceId: { ideal: settings.deviceId } } : {},
    },
  ];

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: attempt.constraints, video: false });
      return { stream, statusNote: attempt.note };
    } catch (error) {
      if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "NotFoundError")) {
        throw error;
      }
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function syncSettingsFromTrack(requested: MicConstraintSettings, applied: Record<string, unknown>): MicConstraintSettings {
  const echo = applied.echoCancellation;
  const echoMode = echo === "remote-only" || echo === "all" ? echo : typeof echo === "boolean" ? (echo ? "true" : "false") : requested.echoCancellation;

  return {
    ...requested,
    echoCancellation: echoMode,
    noiseSuppression: typeof applied.noiseSuppression === "boolean" ? applied.noiseSuppression : requested.noiseSuppression,
    autoGainControl: typeof applied.autoGainControl === "boolean" ? applied.autoGainControl : requested.autoGainControl,
    voiceIsolation: typeof applied.voiceIsolation === "boolean" ? applied.voiceIsolation : requested.voiceIsolation,
  };
}

function stopAllTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}
