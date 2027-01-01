import { BehaviorSubject, Subject } from "rxjs";
import { buildResetToAutoConstraints, buildTrackControlConstraint, buildVideoStreamConstraints, getResolutionPreset } from "./camera-capabilities";
import { DEFAULT_TRANSFORM } from "./transform";
import type {
  CameraDeviceInfo,
  CameraSession,
  CameraSessionState,
  ImageCaptureConstructorLike,
  ImageCaptureLike,
  PhotoCapabilitiesLike,
  PhotoSettingsLike,
  ResolutionPresetId,
  TrackCapabilitiesMap,
  TrackControlKey,
  TrackSettingsMap,
} from "./types";

export async function enumerateVideoInputs(): Promise<readonly CameraDeviceInfo[]> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
    return [];
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const videoInputs = devices.filter((d) => d.kind === "videoinput");
  return videoInputs.map((device, index) => ({
    deviceId: device.deviceId,
    label: device.label.trim() || `Camera ${index + 1}`,
    groupId: device.groupId,
  }));
}

export async function unlockAndRefreshCameras(
  requestPtz: boolean,
): Promise<{ readonly devices: readonly CameraDeviceInfo[]; readonly warning: string | null }> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    throw new Error("navigator.mediaDevices.getUserMedia() is not available in this context.");
  }

  let warning: string | null = null;
  let probeStream: MediaStream | null = null;

  try {
    const videoConstraint = requestPtz ? ({ panTiltZoom: true } as MediaTrackConstraints) : true;
    probeStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
  } catch (err) {
    if (requestPtz) {
      warning = `PTZ permission request failed (${toErrorMessage(err)}); fell back to standard camera permission.`;
      probeStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } else {
      throw err;
    }
  } finally {
    if (probeStream) {
      for (const track of probeStream.getTracks()) {
        track.stop();
      }
    }
  }

  const devices = await enumerateVideoInputs();
  return { devices, warning };
}

export async function openCameraSession(params: {
  readonly deviceId: string | null;
  readonly fallbackLabel: string;
  readonly presetId: ResolutionPresetId;
  readonly requestPtz: boolean;
}): Promise<{ readonly session: CameraSession; readonly warning: string | null }> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    throw new Error("navigator.mediaDevices.getUserMedia() is not available.");
  }

  let warning: string | null = null;
  let ptzGranted = params.requestPtz;
  let stream: MediaStream;

  try {
    const constraints = buildVideoStreamConstraints(params.deviceId, params.presetId, params.requestPtz);
    stream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
  } catch (err) {
    if (params.requestPtz) {
      warning = `Could not open with panTiltZoom: true (${toErrorMessage(err)}). Re-opened without PTZ.`;
      ptzGranted = false;
      const fallbackConstraints = buildVideoStreamConstraints(params.deviceId, params.presetId, false);
      stream = await navigator.mediaDevices.getUserMedia({ video: fallbackConstraints, audio: false });
    } else {
      throw err;
    }
  }

  const track = stream.getVideoTracks()[0];
  if (!track) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error("Opened MediaStream contains no video track.");
  }

  const imageCapture = createImageCaptureInstance(track);
  const trackCapabilities = readTrackCapabilities(track);
  const trackSettings = readTrackSettings(track);
  const [photoCapabilities, photoSettings] = await Promise.all([readPhotoCapabilities(imageCapture), readPhotoSettings(imageCapture)]);

  const resolvedDeviceId = trackSettings?.deviceId || params.deviceId || `default-${Date.now()}`;
  const label = track.label.trim() || params.fallbackLabel || "Camera";

  const initialState: CameraSessionState = {
    label,
    presetId: params.presetId,
    ptzRequested: ptzGranted,
    videoWidth: trackSettings?.width ?? 0,
    videoHeight: trackSettings?.height ?? 0,
    trackCapabilities,
    trackSettings,
    photoCapabilities,
    photoSettings,
    desiredPhotoSettings: photoSettings ? { ...photoSettings } : {},
    transform: { ...DEFAULT_TRANSFORM },
    lastError: warning,
    isEnded: track.readyState === "ended",
    isApplying: false,
    isCapturing: false,
  };

  const state$ = new BehaviorSubject<CameraSessionState>(initialState);
  const flash$ = new Subject<number>();

  track.addEventListener("ended", () => {
    state$.next({ ...state$.value, isEnded: true });
  });

  const session: CameraSession = {
    id: createSessionId(),
    deviceId: resolvedDeviceId,
    stream,
    track,
    imageCapture,
    state$,
    videoElRef: { current: null },
    flash$,
  };

  return { session, warning };
}

export async function refreshSessionHardwareState(session: CameraSession): Promise<void> {
  const trackCapabilities = readTrackCapabilities(session.track);
  const trackSettings = readTrackSettings(session.track);
  const [photoCapabilities, photoSettings] = await Promise.all([readPhotoCapabilities(session.imageCapture), readPhotoSettings(session.imageCapture)]);

  session.state$.next({
    ...session.state$.value,
    trackCapabilities,
    trackSettings,
    photoCapabilities,
    photoSettings,
  });
}

export async function applyTrackControlChange(session: CameraSession, key: TrackControlKey, value: string | number | boolean): Promise<void> {
  const current = session.state$.value;
  if (current.isEnded || session.track.readyState === "ended") return;

  const constraints = buildTrackControlConstraint(key, value, current.trackCapabilities);
  const optimisticPatch = (constraints.advanced?.[0] ?? { [key]: value }) as Record<string, unknown>;
  session.state$.next({
    ...current,
    trackSettings: current.trackSettings ? { ...current.trackSettings, ...optimisticPatch } : (optimisticPatch as TrackSettingsMap),
    isApplying: true,
    lastError: null,
  });
  try {
    await session.track.applyConstraints(constraints);
    const trackSettings = readTrackSettings(session.track);
    const photoSettings = await readPhotoSettings(session.imageCapture);
    session.state$.next({
      ...session.state$.value,
      trackSettings,
      photoSettings: photoSettings ?? session.state$.value.photoSettings,
      isApplying: false,
      lastError: null,
    });
  } catch (err) {
    const revertedSettings = readTrackSettings(session.track);
    session.state$.next({
      ...session.state$.value,
      trackSettings: revertedSettings ?? current.trackSettings,
      isApplying: false,
      lastError: `Failed to set ${key}: ${toErrorMessage(err)}`,
    });
  }
}

export async function applyResolutionPresetToSession(session: CameraSession, presetId: ResolutionPresetId): Promise<void> {
  const current = session.state$.value;
  if (current.isEnded || session.track.readyState === "ended") return;

  const preset = getResolutionPreset(presetId);
  session.state$.next({ ...current, presetId, isApplying: true, lastError: null });

  try {
    await session.track.applyConstraints({
      width: { ideal: preset.width },
      height: { ideal: preset.height },
    });
    const trackCapabilities = readTrackCapabilities(session.track);
    const trackSettings = readTrackSettings(session.track);
    const [photoCapabilities, photoSettings] = await Promise.all([readPhotoCapabilities(session.imageCapture), readPhotoSettings(session.imageCapture)]);
    session.state$.next({
      ...session.state$.value,
      presetId,
      trackCapabilities,
      trackSettings,
      photoCapabilities,
      photoSettings,
      videoWidth: trackSettings?.width ?? session.state$.value.videoWidth,
      videoHeight: trackSettings?.height ?? session.state$.value.videoHeight,
      isApplying: false,
      lastError: null,
    });
  } catch (err) {
    session.state$.next({
      ...session.state$.value,
      isApplying: false,
      lastError: `Failed to switch resolution to ${preset.label}: ${toErrorMessage(err)}`,
    });
  }
}

export async function resetSessionControlsToAuto(session: CameraSession): Promise<void> {
  const current = session.state$.value;
  if (current.isEnded || session.track.readyState === "ended") return;

  session.state$.next({ ...current, isApplying: true, lastError: null });
  try {
    const resetConstraints = buildResetToAutoConstraints(current.trackCapabilities);
    if (Object.keys(resetConstraints).length > 0) {
      await session.track.applyConstraints(resetConstraints);
    }
    const trackCapabilities = readTrackCapabilities(session.track);
    const trackSettings = readTrackSettings(session.track);
    const [photoCapabilities, photoSettings] = await Promise.all([readPhotoCapabilities(session.imageCapture), readPhotoSettings(session.imageCapture)]);
    session.state$.next({
      ...session.state$.value,
      trackCapabilities,
      trackSettings,
      photoCapabilities,
      photoSettings,
      desiredPhotoSettings: photoSettings ? { ...photoSettings } : {},
      isApplying: false,
      lastError: null,
    });
  } catch (err) {
    session.state$.next({
      ...session.state$.value,
      isApplying: false,
      lastError: `Failed to reset controls: ${toErrorMessage(err)}`,
    });
  }
}

export function updateDesiredPhotoSetting<K extends keyof PhotoSettingsLike>(session: CameraSession, key: K, value: PhotoSettingsLike[K]): void {
  const current = session.state$.value;
  const nextDesired: PhotoSettingsLike = {
    ...current.desiredPhotoSettings,
    [key]: value,
  };
  session.state$.next({
    ...current,
    desiredPhotoSettings: nextDesired,
  });
}

export function closeCameraSession(session: CameraSession): void {
  for (const track of session.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track
    }
  }
  session.videoElRef.current = null;
  session.flash$.complete();
}

function createImageCaptureInstance(track: MediaStreamTrack): ImageCaptureLike | null {
  const g = globalThis as unknown as { ImageCapture?: ImageCaptureConstructorLike };
  if (typeof g.ImageCapture !== "function") return null;
  try {
    return new g.ImageCapture(track);
  } catch {
    return null;
  }
}

function readTrackCapabilities(track: MediaStreamTrack): TrackCapabilitiesMap | null {
  try {
    const fn = (track as unknown as { getCapabilities?: () => TrackCapabilitiesMap }).getCapabilities;
    if (typeof fn !== "function") return null;
    return fn.call(track);
  } catch {
    return null;
  }
}

function readTrackSettings(track: MediaStreamTrack): TrackSettingsMap | null {
  try {
    return track.getSettings() as TrackSettingsMap;
  } catch {
    return null;
  }
}

async function readPhotoCapabilities(imageCapture: ImageCaptureLike | null): Promise<PhotoCapabilitiesLike | null> {
  if (!imageCapture || typeof imageCapture.getPhotoCapabilities !== "function") return null;
  try {
    return await imageCapture.getPhotoCapabilities();
  } catch {
    return null;
  }
}

async function readPhotoSettings(imageCapture: ImageCaptureLike | null): Promise<PhotoSettingsLike | null> {
  if (!imageCapture || typeof imageCapture.getPhotoSettings !== "function") return null;
  try {
    return await imageCapture.getPhotoSettings();
  } catch {
    return null;
  }
}

function createSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cam-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
