import { BehaviorSubject } from "rxjs";
import { formatError } from "../../../shared/format";
import type { PhotoSettingsInput, VideoTransform } from "../../../shared/media-types";
import type { PreferencesStore } from "../../preferences/preferences-store";
import { captureStillFromCamera } from "../shared/canvas-capture";
import {
  bindTrackEnded,
  createBaseSourceOps,
  createSourceId,
  createVisualTelemetry,
  readTrackCapabilities,
  readTrackSettings,
  stopStreamTracks,
} from "../shared/track-utils";
import type { CameraControlKey, CameraSourceHandle, CameraSourceState } from "../types";
import {
  buildCameraControlConstraint,
  buildCameraDimensionConstraints,
  buildCameraStreamConstraints,
  buildResetCameraConstraints,
  buildSavedControlsConstraintBatch,
  doesTrackMatchDimensions,
  extractCameraControlValues,
  parsePhotoCapabilities,
} from "./camera-constraints";

export interface OpenCameraOptions {
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly preferences: PreferencesStore;
  readonly onTrackEnded?: (sourceId: string) => void;
  readonly onDeviceChanged?: () => void;
  readonly onArmOrEndChanged?: () => void;
}

export async function openCameraSource(options: OpenCameraOptions): Promise<CameraSourceHandle> {
  const { preferences } = options;
  const preOpen = preferences.resolveCamera({ deviceId: options.deviceId, label: options.fallbackLabel });

  const stream = await acquireCameraStream({
    deviceId: options.deviceId,
    width: preOpen.width,
    height: preOpen.height,
    frameRate: preOpen.frameRate ?? undefined,
    requestPtz: preOpen.requestPtz,
  });

  const track = stream.getVideoTracks()[0];
  if (!track) {
    stopStreamTracks(stream);
    throw new Error("Camera stream returned no video track.");
  }

  const id = createSourceId("cam");
  const rawCapabilities = readTrackCapabilities(track);
  let rawSettings = readTrackSettings(track);
  const resolvedDeviceId = typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : (options.deviceId ?? "");
  const hardwareLabel = track.label || options.fallbackLabel || `Camera ${id.split("-")[1] ?? ""}`;

  const resolved = preferences.resolveCamera({ deviceId: resolvedDeviceId, label: hardwareLabel });
  rawSettings = await restoreSavedCameraControls(track, resolved.controls, rawCapabilities, rawSettings);

  const width = numField(rawSettings, "width");
  const height = numField(rawSettings, "height");
  const frameRate = Math.round(numField(rawSettings, "frameRate"));

  const state$ = new BehaviorSubject<CameraSourceState>({
    id,
    kind: "camera",
    label: resolved.customLabel || hardwareLabel,
    hardwareLabel,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities,
    rawSettings,
    hasCustomPrefs: resolved.hasDeviceOverride,
    deviceId: resolvedDeviceId,
    requestPtz: resolved.requestPtz,
    width,
    height,
    frameRate,
    pausePreviewOnRec: resolved.pausePreviewOnRec,
    videoMimeType: resolved.videoMimeType,
    videoBitsPerSecond: resolved.videoBitsPerSecond,
    transform: resolved.transform,
    transformMode: resolved.transformMode,
    controls: extractCameraControlValues(rawSettings),
    photoCapabilities: await readPhotoCapabilities(track),
    photoSettings: resolved.photoSettings,
    photoFormat: resolved.photoFormat,
    photoApplyTransform: resolved.photoApplyTransform,
    photoEngine: resolved.photoEngine,
  });

  const stream$ = new BehaviorSubject<MediaStream>(stream);
  const { telemetry$, updateTelemetry } = createVisualTelemetry(width, height);
  const baseOps = createBaseSourceOps(id, state$, stream$, options);
  bindTrackEnded(track, stream$, baseOps.markEnded);

  const identity = () => ({ deviceId: state$.value.deviceId, label: state$.value.hardwareLabel });
  const hasOverride = () => preferences.resolveCamera(identity()).hasDeviceOverride;

  let controlInFlight = false;
  let pendingBatch: Record<string, unknown> | null = null;

  const applyDimensionsInternal = async (w: number, h: number, fps: number | undefined, persist: boolean): Promise<void> => {
    const prev = state$.value;
    const initTrack = stream$.value.getVideoTracks()[0];
    if (!initTrack) return;

    const targetW = Math.max(160, Math.round(w));
    const targetH = Math.max(120, Math.round(h));
    const targetFps = fps && fps > 0 ? Math.round(fps) : undefined;

    for (const exact of [true, false]) {
      try {
        await initTrack.applyConstraints(buildCameraDimensionConstraints({ width: targetW, height: targetH, frameRate: targetFps, exact }));
        break;
      } catch {
        // try next
      }
    }

    let activeTrack = initTrack;
    let updatedSettings = readTrackSettings(activeTrack);

    if (!doesTrackMatchDimensions(updatedSettings, targetW, targetH) && prev.deviceId) {
      try {
        const oldStream = stream$.value;
        let newStream: MediaStream;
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
          stream$.next(newStream);
          if (oldStream !== newStream) stopStreamTracks(oldStream);
          activeTrack = newTrack;
          updatedSettings = readTrackSettings(newTrack);
          bindTrackEnded(newTrack, stream$, baseOps.markEnded);
        }
      } catch (err) {
        state$.next({ ...state$.value, error: `Could not switch to ${targetW}×${targetH}: ${formatError(err)}` });
        return;
      }
    }

    const actualW = numField(updatedSettings, "width", prev.width);
    const actualH = numField(updatedSettings, "height", prev.height);
    const actualFps = Math.round(numField(updatedSettings, "frameRate", prev.frameRate));

    if (persist) preferences.saveCameraDevicePatch(identity(), { width: targetW, height: targetH, frameRate: targetFps ?? null });

    state$.next({
      ...state$.value,
      ended: false,
      error: actualW === targetW && actualH === targetH ? null : `Camera negotiated ${actualW}×${actualH} (closest supported to ${targetW}×${targetH})`,
      width: actualW,
      height: actualH,
      frameRate: actualFps,
      rawCapabilities: readTrackCapabilities(activeTrack),
      rawSettings: updatedSettings,
      controls: extractCameraControlValues(updatedSettings),
      photoCapabilities: await readPhotoCapabilities(activeTrack),
      hasCustomPrefs: hasOverride(),
    });
    telemetry$.next({ width: actualW, height: actualH, droppedFrames: 0 });
  };

  return {
    id,
    kind: "camera",
    state$,
    stream$,
    telemetry$,
    updateTelemetry,
    ...baseOps,

    rename(label) {
      preferences.saveCameraDevicePatch(identity(), { customLabel: label.trim() === state$.value.hardwareLabel.trim() ? "" : label });
      state$.next({ ...state$.value, label, hasCustomPrefs: hasOverride() });
    },

    async switchDeviceOrPtz(deviceId, requestPtz) {
      const prev = state$.value;
      const sameDevice = deviceId === prev.deviceId;
      const targetPrefs = sameDevice ? { ...preferences.resolveCamera(identity()), requestPtz } : preferences.resolveCamera({ deviceId });

      try {
        const newStream = await acquireCameraStream({
          deviceId: deviceId || undefined,
          width: sameDevice ? prev.width || targetPrefs.width : targetPrefs.width,
          height: sameDevice ? prev.height || targetPrefs.height : targetPrefs.height,
          frameRate: sameDevice ? prev.frameRate || undefined : (targetPrefs.frameRate ?? undefined),
          requestPtz: sameDevice ? requestPtz : targetPrefs.requestPtz,
        });
        const newTrack = newStream.getVideoTracks()[0];
        if (!newTrack) {
          stopStreamTracks(newStream);
          throw new Error("Selected camera returned no video track.");
        }

        const oldStream = stream$.value;
        stream$.next(newStream);
        stopStreamTracks(oldStream);
        bindTrackEnded(newTrack, stream$, baseOps.markEnded);

        const nextCaps = readTrackCapabilities(newTrack);
        let nextSettings = readTrackSettings(newTrack);
        const nextDeviceId = typeof nextSettings?.deviceId === "string" ? nextSettings.deviceId : deviceId;
        const nextHwLabel = newTrack.label || prev.hardwareLabel;
        const nextIdentity = { deviceId: nextDeviceId, label: nextHwLabel };
        const nextResolved = preferences.resolveCamera(nextIdentity);

        if (sameDevice) {
          preferences.saveCameraDevicePatch(nextIdentity, { requestPtz });
        } else {
          nextSettings = await restoreSavedCameraControls(newTrack, nextResolved.controls, nextCaps, nextSettings);
        }

        const cfg = sameDevice ? prev : nextResolved;
        const nextW = numField(nextSettings, "width");
        const nextH = numField(nextSettings, "height");
        state$.next({
          ...prev,
          label: sameDevice ? prev.label : nextResolved.customLabel || nextHwLabel,
          hardwareLabel: nextHwLabel,
          ended: false,
          error: null,
          deviceId: nextDeviceId,
          requestPtz: sameDevice ? requestPtz : nextResolved.requestPtz,
          width: nextW,
          height: nextH,
          frameRate: Math.round(numField(nextSettings, "frameRate")),
          videoMimeType: cfg.videoMimeType,
          videoBitsPerSecond: cfg.videoBitsPerSecond,
          pausePreviewOnRec: cfg.pausePreviewOnRec,
          transform: cfg.transform,
          transformMode: cfg.transformMode,
          photoFormat: cfg.photoFormat,
          photoApplyTransform: cfg.photoApplyTransform,
          photoEngine: cfg.photoEngine,
          photoSettings: cfg.photoSettings,
          rawCapabilities: nextCaps,
          rawSettings: nextSettings,
          controls: extractCameraControlValues(nextSettings),
          photoCapabilities: await readPhotoCapabilities(newTrack),
          hasCustomPrefs: preferences.resolveCamera(nextIdentity).hasDeviceOverride,
        });
        telemetry$.next({ width: nextW, height: nextH, droppedFrames: 0 });
        options.onDeviceChanged?.();
      } catch (err) {
        state$.next({ ...prev, error: `Camera switch failed: ${formatError(err)}` });
      }
    },

    applyDimensions: (w, h, fps) => applyDimensionsInternal(w, h, fps, true),

    updateRecording(patch) {
      preferences.saveCameraDevicePatch(identity(), patch);
      state$.next({ ...state$.value, ...patch, hasCustomPrefs: hasOverride() });
    },

    setTransform(transform: VideoTransform) {
      preferences.saveCameraDevicePatch(identity(), { transform });
      state$.next({ ...state$.value, transform, hasCustomPrefs: hasOverride() });
    },

    async applyControl(key: CameraControlKey, value) {
      const prev = state$.value;
      const constraint = buildCameraControlConstraint(key, value, prev.rawCapabilities);
      if (key !== "torch") preferences.saveCameraDevicePatch(identity(), { controls: constraint });
      state$.next({ ...prev, error: null, controls: { ...prev.controls, ...constraint }, hasCustomPrefs: hasOverride() });

      pendingBatch = { ...(pendingBatch ?? {}), ...constraint };
      if (controlInFlight) return;
      controlInFlight = true;

      try {
        while (pendingBatch) {
          const batch = pendingBatch;
          pendingBatch = null;
          const activeTrack = stream$.value.getVideoTracks()[0];
          if (!activeTrack) break;
          try {
            await activeTrack.applyConstraints({ advanced: [batch as MediaTrackConstraintSet] });
            const updatedSettings = readTrackSettings(activeTrack);
            const cur = state$.value;
            state$.next({
              ...cur,
              error: null,
              rawSettings: updatedSettings,
              controls: { ...cur.controls, ...extractCameraControlValues(updatedSettings), ...(pendingBatch ?? {}) },
            });
          } catch (err) {
            state$.next({ ...state$.value, error: `Control ${key} failed: ${formatError(err)}` });
          }
        }
      } finally {
        controlInFlight = false;
      }
    },

    refreshTrackSettings() {
      const activeTrack = stream$.value.getVideoTracks()[0];
      const updatedSettings = activeTrack ? readTrackSettings(activeTrack) : null;
      if (!updatedSettings) return;
      const cur = state$.value;
      state$.next({ ...cur, rawSettings: updatedSettings, controls: { ...cur.controls, ...extractCameraControlValues(updatedSettings) } });
    },

    async resetControls() {
      const activeTrack = stream$.value.getVideoTracks()[0];
      if (!activeTrack) return;
      preferences.saveCameraDevicePatch(identity(), { controls: {} });
      const reset = buildResetCameraConstraints(state$.value.rawCapabilities);
      if (Object.keys(reset).length === 0) {
        state$.next({ ...state$.value, hasCustomPrefs: hasOverride() });
        return;
      }
      try {
        await activeTrack.applyConstraints({ advanced: [reset as MediaTrackConstraintSet] });
        const updatedSettings = readTrackSettings(activeTrack);
        state$.next({
          ...state$.value,
          error: null,
          rawSettings: updatedSettings,
          controls: extractCameraControlValues(updatedSettings),
          hasCustomPrefs: hasOverride(),
        });
      } catch (err) {
        state$.next({ ...state$.value, error: `Reset failed: ${formatError(err)}` });
      }
    },

    updatePhotoConfig(patch) {
      preferences.saveCameraDevicePatch(identity(), patch);
      state$.next({ ...state$.value, ...patch, hasCustomPrefs: hasOverride() });
    },

    updatePhotoSettings(patch: Partial<PhotoSettingsInput>) {
      const photoSettings = { ...state$.value.photoSettings, ...patch };
      preferences.saveCameraDevicePatch(identity(), { photoSettings });
      state$.next({ ...state$.value, photoSettings, hasCustomPrefs: hasOverride() });
    },

    capturePhoto: (videoEl) => captureStillFromCamera(stream$.value, state$.value, videoEl),

    saveAsTypeDefault() {
      const s = state$.value;
      preferences.promoteCameraToDefault(identity(), {
        width: s.width || 1920,
        height: s.height || 1080,
        frameRate: s.frameRate || null,
        requestPtz: s.requestPtz,
        videoMimeType: s.videoMimeType,
        videoBitsPerSecond: s.videoBitsPerSecond,
        pausePreviewOnRec: s.pausePreviewOnRec,
        transform: s.transform,
        transformMode: s.transformMode,
        photoFormat: s.photoFormat,
        photoApplyTransform: s.photoApplyTransform,
        photoEngine: s.photoEngine,
      });
      state$.next({ ...state$.value, hasCustomPrefs: hasOverride() });
    },

    async resetToDefaults() {
      preferences.resetCameraDevice(identity());
      const defaults = preferences.resolveCamera(identity());
      const cur = state$.value;

      state$.next({
        ...cur,
        label: cur.hardwareLabel,
        requestPtz: defaults.requestPtz,
        videoMimeType: defaults.videoMimeType,
        videoBitsPerSecond: defaults.videoBitsPerSecond,
        pausePreviewOnRec: defaults.pausePreviewOnRec,
        transform: defaults.transform,
        transformMode: defaults.transformMode,
        photoFormat: defaults.photoFormat,
        photoApplyTransform: defaults.photoApplyTransform,
        photoEngine: defaults.photoEngine,
        photoSettings: {},
        hasCustomPrefs: false,
      });

      const activeTrack = stream$.value.getVideoTracks()[0];
      const reset = buildResetCameraConstraints(state$.value.rawCapabilities);
      if (activeTrack && Object.keys(reset).length > 0) {
        try {
          await activeTrack.applyConstraints({ advanced: [reset as MediaTrackConstraintSet] });
          const updatedSettings = readTrackSettings(activeTrack);
          state$.next({ ...state$.value, rawSettings: updatedSettings, controls: extractCameraControlValues(updatedSettings) });
        } catch {
          // Non-fatal
        }
      }

      if (cur.width !== defaults.width || cur.height !== defaults.height || (defaults.frameRate !== null && cur.frameRate !== defaults.frameRate)) {
        await applyDimensionsInternal(defaults.width, defaults.height, defaults.frameRate ?? undefined, false);
      }
    },
  };
}

function numField(raw: Record<string, unknown> | null, key: string, fallback = 0): number {
  const v = raw?.[key];
  return typeof v === "number" ? v : fallback;
}

async function restoreSavedCameraControls(
  track: MediaStreamTrack,
  controls: CameraSourceState["controls"],
  rawCaps: Record<string, unknown> | null,
  rawSettings: Record<string, unknown> | null,
): Promise<Record<string, unknown> | null> {
  const batch = buildSavedControlsConstraintBatch(controls, rawCaps);
  if (Object.keys(batch).length === 0) return rawSettings;
  try {
    await track.applyConstraints({ advanced: [batch as MediaTrackConstraintSet] });
    return readTrackSettings(track);
  } catch {
    return rawSettings;
  }
}

async function acquireCameraStream(options: {
  readonly deviceId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  readonly exactDimensions?: boolean;
  readonly requestPtz: boolean;
}): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia(buildCameraStreamConstraints(options));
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

async function readPhotoCapabilities(track: MediaStreamTrack) {
  const icCtor = (globalThis as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { getPhotoCapabilities?: () => Promise<Record<string, unknown>> } })
    .ImageCapture;
  if (typeof icCtor !== "function") return null;
  try {
    const ic = new icCtor(track);
    return typeof ic.getPhotoCapabilities === "function" ? parsePhotoCapabilities(await ic.getPhotoCapabilities()) : null;
  } catch {
    return null;
  }
}
