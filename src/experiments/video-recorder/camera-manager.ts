import { BehaviorSubject } from "rxjs";
import {
  buildAdvancedControlConstraints,
  buildCaptureConstraints,
  buildResetHardwareConstraints,
  buildTrackFormatConstraints,
  type HardwareControlKey,
  type HardwareControlValue,
} from "./camera-controls";
import type {
  CameraSession,
  CameraState,
  ExtendedMediaTrackCapabilities,
  ExtendedMediaTrackSettings,
  FpsPreset,
  ResolutionPresetId,
  TransformRecordMode,
  VideoDeviceOption,
} from "./camera-types";
import { DEFAULT_TRANSFORM } from "./transform-math";

export interface OpenCameraOptions {
  readonly index: number;
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly resolutionPreset: ResolutionPresetId;
  readonly fpsPreset: FpsPreset;
  readonly requestPtz: boolean;
  readonly includeAudio: boolean;
  readonly transformMode?: TransformRecordMode;
}

export async function enumerateVideoDevices(): Promise<readonly VideoDeviceOption[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
    return [];
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  const videoInputs = devices.filter((d) => d.kind === "videoinput");

  return videoInputs.map((device, index) => {
    const trimmed = device.label.trim();
    const isPlaceholderLabel = trimmed.length === 0;
    return {
      deviceId: device.deviceId,
      groupId: device.groupId,
      label: isPlaceholderLabel ? `Camera ${index + 1} (locked)` : trimmed,
      isPlaceholderLabel,
    };
  });
}

export async function unlockAndEnumerateVideoDevices(requestPtz: boolean): Promise<readonly VideoDeviceOption[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    throw new Error("navigator.mediaDevices.getUserMedia is not available in this browser context.");
  }

  const constraints = buildCaptureConstraints({
    resolutionPreset: "auto",
    fpsPreset: "auto",
    requestPtz,
    includeAudio: false,
  });

  const tempStream = await navigator.mediaDevices.getUserMedia(constraints);
  for (const track of tempStream.getTracks()) {
    track.stop();
  }

  return enumerateVideoDevices();
}

export async function openCameraSession(options: OpenCameraOptions): Promise<CameraSession> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    throw new Error("navigator.mediaDevices.getUserMedia is not available in this browser context.");
  }

  const constraints = buildCaptureConstraints({
    deviceId: options.deviceId,
    resolutionPreset: options.resolutionPreset,
    fpsPreset: options.fpsPreset,
    requestPtz: options.requestPtz,
    includeAudio: options.includeAudio,
  });

  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error("Camera stream returned no video track.");
  }

  const audioTrack = stream.getAudioTracks()[0] ?? null;
  const capabilities = readTrackCapabilities(videoTrack);
  const settings = readTrackSettings(videoTrack);
  const label = videoTrack.label.trim() || options.fallbackLabel || `Camera ${options.index}`;
  const resolvedDeviceId = settings.deviceId || options.deviceId || "";
  const id = `cam-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const initialState: CameraState = {
    label,
    armed: true,
    requestPtz: options.requestPtz,
    hasAudio: audioTrack !== null,
    resolutionPreset: options.resolutionPreset,
    fpsPreset: options.fpsPreset,
    transform: DEFAULT_TRANSFORM,
    transformMode: options.transformMode ?? "raw",
    recordingStatus: "idle",
    capabilities,
    settings,
    telemetry: {
      width: settings.width ?? 0,
      height: settings.height ?? 0,
      frameRate: settings.frameRate ?? 0,
      recordedBytes: 0,
      totalVideoFrames: 0,
      droppedVideoFrames: 0,
    },
    trackEnded: videoTrack.readyState === "ended",
    controlError: null,
    formatError: null,
  };

  const state$ = new BehaviorSubject<CameraState>(initialState);

  videoTrack.addEventListener("ended", () => {
    patchCameraState(state$, { trackEnded: true });
  });

  return {
    id,
    index: options.index,
    deviceId: resolvedDeviceId,
    stream,
    videoTrack,
    audioTrack,
    state$,
  };
}

export function closeCameraSession(session: CameraSession): void {
  for (const track of session.stream.getTracks()) {
    track.stop();
  }
  session.state$.complete();
}

export function patchCameraState(state$: BehaviorSubject<CameraState>, patch: Partial<CameraState>): void {
  if (state$.closed) return;
  state$.next({
    ...state$.value,
    ...patch,
  });
}

export function refreshCameraSnapshot(session: CameraSession): void {
  if (session.state$.closed) return;
  const capabilities = readTrackCapabilities(session.videoTrack);
  const settings = readTrackSettings(session.videoTrack);
  const prev = session.state$.value;
  session.state$.next({
    ...prev,
    capabilities,
    settings,
    trackEnded: session.videoTrack.readyState === "ended",
    telemetry: {
      ...prev.telemetry,
      width: settings.width ?? prev.telemetry.width,
      height: settings.height ?? prev.telemetry.height,
      frameRate: settings.frameRate ?? prev.telemetry.frameRate,
    },
  });
}

export async function applyCameraHardwareControl(session: CameraSession, key: HardwareControlKey, value: HardwareControlValue): Promise<void> {
  const current = session.state$.value;
  const constraints = buildAdvancedControlConstraints(key, value, current.capabilities, current.settings);

  try {
    await session.videoTrack.applyConstraints(constraints as MediaTrackConstraints);
    patchCameraState(session.state$, { controlError: null });
    refreshCameraSnapshot(session);
  } catch (err) {
    const message = formatMediaError(err, `Failed to apply ${key}`);
    patchCameraState(session.state$, { controlError: message });
    refreshCameraSnapshot(session);
  }
}

export async function resetCameraHardwareControls(session: CameraSession): Promise<void> {
  const current = session.state$.value;
  const constraints = buildResetHardwareConstraints(current.capabilities);
  const firstAdvanced = constraints.advanced?.[0];

  if (!firstAdvanced || Object.keys(firstAdvanced).length === 0) {
    patchCameraState(session.state$, { controlError: null });
    refreshCameraSnapshot(session);
    return;
  }

  try {
    await session.videoTrack.applyConstraints(constraints as MediaTrackConstraints);
    patchCameraState(session.state$, { controlError: null });
    refreshCameraSnapshot(session);
  } catch (err) {
    const message = formatMediaError(err, "Failed to reset hardware controls");
    patchCameraState(session.state$, { controlError: message });
    refreshCameraSnapshot(session);
  }
}

export async function applyCameraFormat(session: CameraSession, resolutionPreset: ResolutionPresetId, fpsPreset: FpsPreset): Promise<void> {
  const constraints = buildTrackFormatConstraints(resolutionPreset, fpsPreset);

  try {
    await session.videoTrack.applyConstraints(constraints);
    patchCameraState(session.state$, {
      resolutionPreset,
      fpsPreset,
      formatError: null,
    });
    refreshCameraSnapshot(session);
  } catch (err) {
    const message = formatMediaError(err, "Failed to apply resolution/FPS constraints");
    patchCameraState(session.state$, { formatError: message });
    refreshCameraSnapshot(session);
  }
}

export function readTrackCapabilities(track: MediaStreamTrack): ExtendedMediaTrackCapabilities {
  try {
    if (typeof track.getCapabilities === "function") {
      return (track.getCapabilities() ?? {}) as ExtendedMediaTrackCapabilities;
    }
  } catch {
    // Some browsers throw if track is ended or unsupported
  }
  return {};
}

export function readTrackSettings(track: MediaStreamTrack): ExtendedMediaTrackSettings {
  try {
    if (typeof track.getSettings === "function") {
      return (track.getSettings() ?? {}) as ExtendedMediaTrackSettings;
    }
  } catch {
    // Ignore when track is already closed
  }
  return {};
}

function formatMediaError(err: unknown, prefix: string): string {
  if (err instanceof Error) {
    return `${prefix}: ${err.name}${err.message ? ` — ${err.message}` : ""}`;
  }
  return `${prefix}: ${String(err)}`;
}
