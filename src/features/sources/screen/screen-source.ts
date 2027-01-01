import { BehaviorSubject } from "rxjs";
import { formatError } from "../../../shared/format";
import type { CaptureControllerLike, VideoContentHint, VideoTransform } from "../../../shared/media-types";
import type { PreferencesStore } from "../../preferences/preferences-store";
import type { AudioEngine } from "../audio/audio-engine";
import { createDisplayAudioSource } from "../audio/audio-source";
import { captureStillFromVideoElement } from "../shared/canvas-capture";
import {
  bindTrackEnded,
  createBaseSourceOps,
  createSourceId,
  createVisualTelemetry,
  readTrackCapabilities,
  readTrackSettings,
  stopStreamTracks,
} from "../shared/track-utils";
import type { AudioSourceHandle, ScreenSourceHandle, ScreenSourceState } from "../types";
import { splitDisplayStreamTracks } from "./display-split";
import { applyControllerFocusBehavior, buildScreenDisplayMediaOptions, DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./screen-options";

export interface OpenScreenOptions {
  readonly audioEngine: AudioEngine;
  readonly preferences: PreferencesStore;
  readonly onTrackEnded?: (sourceId: string) => void;
  readonly onArmOrEndChanged?: () => void;
  readonly onError?: (text: string) => void;
}

export async function openScreenSource(options: OpenScreenOptions): Promise<{ readonly screen: ScreenSourceHandle; readonly audio: AudioSourceHandle | null }> {
  const { preferences } = options;
  const pick = await pickDisplaySurface(preferences);
  const id = createSourceId("screen");
  const prefs = preferences.resolveScreen();
  applyTrackContentHint(pick.videoTrack, prefs.contentHint);

  const state$ = new BehaviorSubject<ScreenSourceState>({
    id,
    kind: "screen",
    label: pick.screenLabel,
    hardwareLabel: pick.screenLabel,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: pick.rawCapabilities,
    rawSettings: pick.rawSettings,
    hasCustomPrefs: preferences.hasTypeOverride("screen"),
    displaySurface: pick.displaySurface,
    width: pick.width,
    height: pick.height,
    frameRate: pick.frameRate,
    pausePreviewOnRec: prefs.pausePreviewOnRec,
    videoMimeType: prefs.videoMimeType,
    videoBitsPerSecond: prefs.videoBitsPerSecond,
    contentHint: prefs.contentHint,
    transform: prefs.transform,
    transformMode: prefs.transformMode,
    photoFormat: prefs.photoFormat,
    zoomLevel: pick.zoomLevel,
    canControlZoom: pick.canControlZoom,
  });

  const stream$ = new BehaviorSubject<MediaStream>(pick.videoStream);
  const { telemetry$, updateTelemetry } = createVisualTelemetry(pick.width, pick.height);
  const baseOps = createBaseSourceOps(id, state$, stream$, options);

  const bindZoom = (ctrl: CaptureControllerLike | null) => {
    const owning = stream$.value;
    ctrl?.addEventListener?.("zoomlevelchange", () => {
      if (stream$.value !== owning) return;
      const prev = state$.value;
      state$.next({ ...prev, zoomLevel: typeof ctrl.zoomLevel === "number" ? ctrl.zoomLevel : prev.zoomLevel });
    });
  };

  bindTrackEnded(pick.videoTrack, stream$, baseOps.markEnded);
  bindZoom(pick.controller);

  const toSplitAudio = (track: MediaStreamTrack | null, label: string | null) =>
    track && label
      ? createDisplayAudioSource({
          audioTrack: track,
          label,
          audioEngine: options.audioEngine,
          preferences,
          onTrackEnded: options.onTrackEnded,
          onArmOrEndChanged: options.onArmOrEndChanged,
        })
      : null;

  const screen: ScreenSourceHandle = {
    id,
    kind: "screen",
    state$,
    stream$,
    telemetry$,
    updateTelemetry,
    controller: pick.controller,
    ...baseOps,

    rename: (label) => state$.next({ ...state$.value, label }),

    async recapture() {
      const next = await pickDisplaySurface(preferences);
      const oldStream = stream$.value;
      screen.controller = next.controller;
      stream$.next(next.videoStream);
      stopStreamTracks(oldStream);
      applyTrackContentHint(next.videoTrack, state$.value.contentHint);
      bindTrackEnded(next.videoTrack, stream$, baseOps.markEnded);
      bindZoom(next.controller);

      state$.next({
        ...state$.value,
        label: next.screenLabel,
        hardwareLabel: next.screenLabel,
        ended: false,
        error: null,
        displaySurface: next.displaySurface,
        width: next.width,
        height: next.height,
        frameRate: next.frameRate,
        zoomLevel: next.zoomLevel,
        canControlZoom: next.canControlZoom,
        rawCapabilities: next.rawCapabilities,
        rawSettings: next.rawSettings,
      });
      telemetry$.next({ width: next.width, height: next.height, droppedFrames: 0 });
      return toSplitAudio(next.audioTrack, next.audioLabel);
    },

    updateRecording(patch) {
      preferences.saveScreenPatch(patch);
      state$.next({ ...state$.value, ...patch, hasCustomPrefs: preferences.hasTypeOverride("screen") });
    },

    setTransform(transform: VideoTransform) {
      preferences.saveScreenPatch({ transform });
      state$.next({ ...state$.value, transform, hasCustomPrefs: preferences.hasTypeOverride("screen") });
    },

    setContentHint(contentHint: VideoContentHint) {
      const track = stream$.value.getVideoTracks()[0];
      if (track) applyTrackContentHint(track, contentHint);
      preferences.saveScreenPatch({ contentHint });
      state$.next({ ...state$.value, contentHint, hasCustomPrefs: preferences.hasTypeOverride("screen") });
    },

    async zoom(action) {
      const ctrl = screen.controller;
      if (!ctrl) return;
      try {
        if (action === "in") await ctrl.increaseZoomLevel?.();
        else if (action === "out") await ctrl.decreaseZoomLevel?.();
        else await ctrl.resetZoomLevel?.();
        if (typeof ctrl.zoomLevel === "number") state$.next({ ...state$.value, zoomLevel: ctrl.zoomLevel });
      } catch (err) {
        options.onError?.(`Tab zoom failed: ${formatError(err)}`);
      }
    },

    capturePhoto(videoEl) {
      const s = state$.value;
      return captureStillFromVideoElement(s.id, s.label, stream$.value, s.transform, videoEl, s.photoFormat);
    },

    resetToDefaults() {
      preferences.resetScreen();
      const defaults = preferences.resolveScreen();
      const track = stream$.value.getVideoTracks()[0];
      if (track) applyTrackContentHint(track, defaults.contentHint);
      state$.next({ ...state$.value, ...defaults, hasCustomPrefs: false });
    },
  };

  return { screen, audio: toSplitAudio(pick.audioTrack, pick.audioLabel) };
}

async function pickDisplaySurface(preferences: PreferencesStore) {
  const captureOptions = { ...DEFAULT_SCREEN_CAPTURE_OPTIONS, ...preferences.snapshot$.value.app.displayAudio };
  const controllerCtor = (globalThis as unknown as { CaptureController?: new () => CaptureControllerLike }).CaptureController;
  const controller = typeof controllerCtor === "function" ? new controllerCtor() : null;
  const rawStream = await navigator.mediaDevices.getDisplayMedia(buildScreenDisplayMediaOptions(captureOptions, controller) as DisplayMediaStreamOptions);
  applyControllerFocusBehavior(controller, captureOptions.focusBehavior);

  const rawVideo = rawStream.getVideoTracks()[0];
  const rawSettings = rawVideo ? readTrackSettings(rawVideo) : null;
  const displaySurface = typeof rawSettings?.displaySurface === "string" ? rawSettings.displaySurface : "surface";

  let split;
  try {
    split = splitDisplayStreamTracks(rawStream, displaySurface);
  } catch (err) {
    stopStreamTracks(rawStream);
    throw err;
  }

  return {
    ...split,
    videoStream: new MediaStream([split.videoTrack]),
    controller,
    displaySurface,
    rawSettings,
    rawCapabilities: readTrackCapabilities(split.videoTrack),
    width: typeof rawSettings?.width === "number" ? rawSettings.width : 0,
    height: typeof rawSettings?.height === "number" ? rawSettings.height : 0,
    frameRate: typeof rawSettings?.frameRate === "number" ? Math.round(rawSettings.frameRate) : 0,
    zoomLevel: typeof controller?.zoomLevel === "number" ? controller.zoomLevel : null,
    canControlZoom: Boolean(controller && typeof controller.increaseZoomLevel === "function" && displaySurface === "browser"),
  };
}

function applyTrackContentHint(track: MediaStreamTrack, hint: VideoContentHint): void {
  try {
    track.contentHint = hint;
  } catch {
    // ignore
  }
}
