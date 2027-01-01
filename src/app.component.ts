import { html, nothing, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, distinctUntilChanged, fromEvent, interval, map, Observable, switchMap, tap } from "rxjs";
import { DEFAULT_SYSTEM_AUDIO_OPTIONS } from "./core/audio-constraints";
import type { CameraControlKey } from "./core/camera-constraints";
import { probeEnvironmentCapabilities } from "./core/capabilities";
import { createParallelRecorder } from "./core/parallel-recorder";
import { DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./core/screen-options";
import { createRecorderStore, pickNextUnopenedDeviceId } from "./core/store";
import type { AudioSourceState, CameraSourceState, CapturedPhoto, ScreenAudioMode, ScreenSourceState, VideoContentHint } from "./core/types";
import { OutputsPanel } from "./components/outputs-panel.component";
import { SourceRow } from "./components/source-row.component";
import { TopBar } from "./components/top-bar.component";
import { createAudioEngine } from "./media/audio-engine";
import { captureStillFromCamera, captureStillFromVideoElement } from "./media/canvas-transform";
import { enumerateMediaDevices, observeDeviceChanges, selectAudioOutputDevice, unlockDevicePermissions, type DeviceInventory } from "./media/devices";
import { downloadObjectUrl, downloadTextFile, pickOutputFolder, savePhotosToFolder } from "./media/file-export";
import {
  applyCameraControlValue,
  applyCameraDimensions,
  applyMicDspSettings,
  applyScreenContentHint,
  openCameraSource,
  openMicSource,
  openScreenSource,
  openSystemAudioSource,
  recaptureScreenSource,
  recaptureSystemAudioSource,
  resetCameraHardwareControls,
  stopSourceEntry,
  switchCameraDeviceOrPtz,
  switchMicDevice,
} from "./media/media-sources";
import { createBrowserStemRecorderFactory } from "./media/stem-recorder-factory";
import "./style.css";
import "./app.component.css";
import { component, observe, withEffect } from "./ui-kit";

const AppComponent = component(() => {
  const capabilities = probeEnvironmentCapabilities();
  const store = createRecorderStore({ capabilities });
  const audioEngine = createAudioEngine();
  const recorderFactory = createBrowserStemRecorderFactory(audioEngine);

  const devices$ = new BehaviorSubject<DeviceInventory>({ cameras: [], mics: [], speakers: [] });
  const cameras$ = devices$.pipe(map((d) => d.cameras));
  const mics$ = devices$.pipe(map((d) => d.mics));
  const speakers$ = devices$.pipe(map((d) => d.speakers));
  const hasOutputFolder$ = store.outputFolder$.pipe(
    map((f) => f !== null),
    distinctUntilChanged(),
  );

  const recorder = createParallelRecorder({
    factory: recorderFactory,
    isMimeSupported: (mime) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime),
    onProgress: ({ totalBytes, perSourceBytes, activeStemCount }) => {
      store.setTransport({ totalBytes, activeStemCount });
      for (const [sourceId, bytes] of perSourceBytes) {
        store.updateSourceState(sourceId, (s) => (s.recordingBytes === bytes ? s : { ...s, recordingBytes: bytes }));
      }
    },
  });

  const refreshDevices = async (unlock = false): Promise<void> => {
    try {
      if (unlock) {
        await unlockDevicePermissions({ video: true, audio: true });
      }
      const inventory = await enumerateMediaDevices();
      devices$.next(inventory);
    } catch (err) {
      store.setBanner({ kind: "error", text: `Device enumeration failed: ${formatErr(err)}` });
    }
  };

  const handleTrackEnded = (sourceId: string): void => {
    if (recorder.isActive()) {
      void recorder.finishSourceEarly(sourceId);
    }
    store.updateSourceState(sourceId, (s) => ({ ...s, ended: true }));
  };

  const handleAddCamera = async (): Promise<void> => {
    try {
      const nextDeviceId = pickNextUnopenedDeviceId(devices$.value.cameras, store.sources$.value, "camera");
      const devLabel = devices$.value.cameras.find((d) => d.deviceId === nextDeviceId)?.label;
      const entry = await openCameraSource({
        deviceId: nextDeviceId,
        fallbackLabel: devLabel,
        requestPtz: false,
        defaults: store.recordingDefaults,
        onTrackEnded: handleTrackEnded,
      });
      store.addSource(entry);
      store.setBanner(null);
      void refreshDevices(false);
    } catch (err) {
      store.setBanner({ kind: "error", text: `Camera error: ${formatErr(err)}` });
    }
  };

  const handleAddScreen = async (): Promise<void> => {
    try {
      const entry = await openScreenSource({
        captureOptions: DEFAULT_SCREEN_CAPTURE_OPTIONS,
        defaults: store.recordingDefaults,
        onTrackEnded: handleTrackEnded,
      });
      store.addSource(entry);
      store.setBanner(null);
    } catch (err) {
      if (!isAbortError(err)) {
        store.setBanner({ kind: "error", text: `Screen capture error: ${formatErr(err)}` });
      }
    }
  };

  const handleAddMic = async (): Promise<void> => {
    try {
      const nextDeviceId = pickNextUnopenedDeviceId(devices$.value.mics, store.sources$.value, "mic");
      const devLabel = devices$.value.mics.find((d) => d.deviceId === nextDeviceId)?.label;
      const entry = await openMicSource({
        deviceId: nextDeviceId,
        fallbackLabel: devLabel,
        audioEngine,
        defaults: store.recordingDefaults,
        onTrackEnded: handleTrackEnded,
      });
      store.addSource(entry);
      store.setBanner(null);
      void refreshDevices(false);
    } catch (err) {
      store.setBanner({ kind: "error", text: `Microphone error: ${formatErr(err)}` });
    }
  };

  const handleAddSystemAudio = async (): Promise<void> => {
    try {
      const entry = await openSystemAudioSource({
        captureOptions: DEFAULT_SYSTEM_AUDIO_OPTIONS,
        audioEngine,
        defaults: store.recordingDefaults,
        onTrackEnded: handleTrackEnded,
      });
      store.addSource(entry);
      store.setBanner(null);
    } catch (err) {
      if (!isAbortError(err)) {
        store.setBanner({ kind: "error", text: `System audio error: ${formatErr(err)}` });
      }
    }
  };

  const handleRemoveSource = async (id: string): Promise<void> => {
    if (recorder.isActive()) {
      await recorder.finishSourceEarly(id);
    }
    const removed = store.removeSource(id);
    if (removed) {
      stopSourceEntry(removed, audioEngine);
    }
  };

  const handleRecordToggle = async (): Promise<void> => {
    const status = store.transport$.value.status;
    if (status === "stopping") return;

    if (status === "idle") {
      try {
        for (const entry of store.sources$.value) {
          if (entry.state$.value.recordingBytes !== 0) {
            store.updateSourceState(entry.id, (s) => ({ ...s, recordingBytes: 0 }));
          }
        }
        const started = await recorder.start(store.sources$.value, {
          timesliceMs: store.recordingDefaults.timesliceMs,
          folder: store.outputFolder$.value,
        });
        store.setTransport({
          status: "recording",
          sessionId: started.sessionId,
          elapsedMs: 0,
          totalBytes: 0,
          activeStemCount: started.stemCount,
        });
        store.setBanner(null);
      } catch (err) {
        store.setBanner({ kind: "error", text: `Failed to start recording: ${formatErr(err)}` });
      }
      return;
    }

    store.setTransport({ status: "stopping" });
    try {
      const take = await recorder.stop();
      if (take) {
        store.addTake(take);
        store.setBanner({
          kind: "info",
          text: `Saved ${take.stems.length} parallel stem${take.stems.length === 1 ? "" : "s"}${take.outputFolderName ? ` to ${take.outputFolderName}` : ""}.`,
        });
      }
    } catch (err) {
      store.setBanner({ kind: "error", text: `Stop recording failed: ${formatErr(err)}` });
    } finally {
      store.setTransport({ status: "idle", sessionId: null, elapsedMs: 0, totalBytes: 0, activeStemCount: 0 });
      for (const entry of store.sources$.value) {
        store.updateSourceState(entry.id, (s) => ({ ...s, recordingBytes: 0 }));
      }
    }
  };

  const handlePauseToggle = (): void => {
    const status = store.transport$.value.status;
    if (status === "recording") {
      recorder.pause();
      store.setTransport({ status: "paused", elapsedMs: recorder.getElapsedMs() });
    } else if (status === "paused") {
      recorder.resume();
      store.setTransport({ status: "recording", elapsedMs: recorder.getElapsedMs() });
    }
  };

  const handleSnapSource = async (sourceId: string, videoEl: HTMLVideoElement | null): Promise<void> => {
    const entry = store.sources$.value.find((e) => e.id === sourceId);
    if (!entry) return;
    const state = entry.state$.value;
    try {
      let photo: CapturedPhoto;
      if (state.kind === "camera") {
        photo = await captureStillFromCamera(entry.stream$.value, state, videoEl);
        store.updateSourceState<CameraSourceState>(sourceId, (s) => ({ ...s, lastSnapAt: Date.now() }));
      } else if (state.kind === "screen") {
        photo = await captureStillFromVideoElement(state.id, state.label, entry.stream$.value, state.transform, videoEl);
      } else {
        return;
      }
      store.addPhoto(photo);
      store.setBanner({ kind: "info", text: `Captured ${photo.filename} (${photo.width}×${photo.height} via ${photo.engineUsed})` });
    } catch (err) {
      store.setBanner({ kind: "error", text: `Snap failed: ${formatErr(err)}` });
    }
  };

  const handleSnapAllCameras = async (): Promise<void> => {
    const cameras = store.sources$.value.filter((e) => e.kind === "camera" && !e.state$.value.ended);
    await Promise.all(cameras.map((cam) => handleSnapSource(cam.id, null)));
  };

  const handlePickOutputFolder = async (): Promise<void> => {
    try {
      const folder = await pickOutputFolder();
      store.setOutputFolder(folder);
      store.setBanner({ kind: "info", text: `Direct-to-folder output: ${folder.name}` });
    } catch (err) {
      if (!isAbortError(err)) {
        store.setBanner({ kind: "error", text: `Folder picker failed: ${formatErr(err)}` });
      }
    }
  };

  const handleSelectAudioOutput = async (): Promise<void> => {
    try {
      const selected = await selectAudioOutputDevice();
      if (selected) {
        await refreshDevices(false);
        store.setBanner({ kind: "info", text: `Audio output available: ${selected.label}` });
      }
    } catch (err) {
      if (!isAbortError(err)) {
        store.setBanner({ kind: "error", text: `Output selection failed: ${formatErr(err)}` });
      }
    }
  };

  const handleScreenZoom = async (sourceId: string, action: "in" | "out" | "reset"): Promise<void> => {
    const entry = store.sources$.value.find((e) => e.id === sourceId);
    const controller = entry?.controller;
    if (!controller) return;
    try {
      if (action === "in") await controller.increaseZoomLevel?.();
      else if (action === "out") await controller.decreaseZoomLevel?.();
      else await controller.resetZoomLevel?.();
      if (typeof controller.zoomLevel === "number") {
        store.updateSourceState<ScreenSourceState>(sourceId, (s) => ({ ...s, zoomLevel: controller.zoomLevel ?? s.zoomLevel }));
      }
    } catch (err) {
      store.setBanner({ kind: "error", text: `Tab zoom failed: ${formatErr(err)}` });
    }
  };

  const initDevicesEffect$ = new Observable<void>(() => {
    void refreshDevices(false);
  });

  const deviceChangeEffect$ = observeDeviceChanges().pipe(
    tap(() => {
      void refreshDevices(false);
    }),
  );

  const timerEffect$ = store.transport$.pipe(
    map((t) => t.status === "recording"),
    distinctUntilChanged(),
    switchMap((recording) => (recording ? interval(250) : EMPTY)),
    tap(() => {
      store.setTransport({ elapsedMs: recorder.getElapsedMs() });
    }),
  );

  const keyboardEffect$ = fromEvent<KeyboardEvent>(window, "keydown").pipe(
    tap((event) => {
      if (isEditableTarget(event.target)) return;
      if (event.key === "Escape") {
        store.collapseAll();
      } else if (event.code === "Space" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (store.transport$.value.status !== "idle" || store.sources$.value.some((e) => e.state$.value.armed && !e.state$.value.ended)) {
          event.preventDefault();
          void handleRecordToggle();
        }
      } else if ((event.key === "p" || event.key === "P") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (store.sources$.value.some((e) => e.kind === "camera" && !e.state$.value.ended)) {
          event.preventDefault();
          void handleSnapAllCameras();
        }
      }
    }),
  );

  const cleanupEffect$ = new Observable<void>(() => {
    return () => {
      for (const entry of store.sources$.value) {
        stopSourceEntry(entry, audioEngine);
      }
      store.clearTakes();
      store.clearPhotos();
      audioEngine.dispose();
    };
  });

  const bannerView$ = store.banner$.pipe(
    map((b) =>
      b
        ? html`
            <div class=${b.kind === "error" ? "banner is-error" : "banner"}>
              <span>${b.text}</span>
              <button type="button" @click=${() => store.setBanner(null)}>×</button>
            </div>
          `
        : nothing,
    ),
  );

  const listView$ = store.sources$.pipe(
    map((entries) =>
      entries.length === 0
        ? html`
            <div class="empty-state">
              <p>No active sources. Add one or more cameras, screens, microphones, or system audio outputs above.</p>
              <p class="muted">All armed sources record in parallel as separate files for post-processing. Click any row header to expand and tweak.</p>
            </div>
          `
        : html`
            <ul class="source-list">
              ${repeat(
                entries,
                (entry) => entry.id,
                (entry) =>
                  SourceRow({
                    entry,
                    audioEngine,
                    videoMimeTypes: capabilities.videoMimeTypes,
                    audioMimeTypes: capabilities.audioMimeTypes,
                    expandedIds$: store.expandedIds$,
                    isRecordingOrPaused$: store.isRecordingOrPaused$,
                    cameras$,
                    mics$,
                    speakers$,
                    setSinkIdSupported: capabilities.setSinkId,
                    onToggleExpand: (multi) => store.toggleExpand(entry.id, multi ? true : undefined),
                    onToggleArm: (armed) => store.updateSourceState(entry.id, (s) => ({ ...s, armed })),
                    onMove: (dir) => store.moveSource(entry.id, dir),
                    onRemove: () => {
                      void handleRemoveSource(entry.id);
                    },
                    onRename: (label) => store.updateSourceState(entry.id, (s) => ({ ...s, label })),
                    onSwitchCameraDeviceOrPtz: (deviceId, requestPtz) => {
                      void switchCameraDeviceOrPtz(entry, { deviceId, requestPtz, onTrackEnded: handleTrackEnded }).then(() => refreshDevices(false));
                    },
                    onApplyCameraDimensions: (width, height, frameRate) => {
                      void applyCameraDimensions(entry, { width, height, frameRate, onTrackEnded: handleTrackEnded });
                    },
                    onUpdateCameraRecording: (patch) => store.updateSourceState<CameraSourceState>(entry.id, (s) => ({ ...s, ...patch })),
                    onSetTransform: (transform) =>
                      store.updateSourceState(entry.id, (s) => (s.kind === "camera" || s.kind === "screen" ? { ...s, transform } : s)),
                    onSetTransformMode: (transformMode) =>
                      store.updateSourceState(entry.id, (s) => (s.kind === "camera" || s.kind === "screen" ? { ...s, transformMode } : s)),
                    onApplyCameraControl: (key: CameraControlKey, value) => {
                      void applyCameraControlValue(entry, key, value);
                    },
                    onResetCameraControls: () => {
                      void resetCameraHardwareControls(entry);
                    },
                    onUpdatePhotoConfig: (patch) => store.updateSourceState<CameraSourceState>(entry.id, (s) => ({ ...s, ...patch })),
                    onUpdatePhotoSettings: (patch) =>
                      store.updateSourceState<CameraSourceState>(entry.id, (s) => ({
                        ...s,
                        photoSettings: { ...s.photoSettings, ...patch },
                      })),
                    onSnapPhoto: (videoEl) => {
                      void handleSnapSource(entry.id, videoEl);
                    },
                    onUpdateScreenCaptureOptions: (patch) =>
                      store.updateSourceState<ScreenSourceState>(entry.id, (s) => ({
                        ...s,
                        captureOptions: { ...s.captureOptions, ...patch },
                      })),
                    onRecaptureScreen: () => {
                      const cur = entry.state$.value as ScreenSourceState;
                      void recaptureScreenSource(entry, cur.captureOptions, handleTrackEnded).catch((err) => {
                        if (!isAbortError(err)) store.setBanner({ kind: "error", text: `Screen re-pick failed: ${formatErr(err)}` });
                      });
                    },
                    onUpdateScreenRecording: (patch) => store.updateSourceState<ScreenSourceState>(entry.id, (s) => ({ ...s, ...patch })),
                    onSetScreenAudioMode: (audioMode: ScreenAudioMode) => store.updateSourceState<ScreenSourceState>(entry.id, (s) => ({ ...s, audioMode })),
                    onSetScreenContentHint: (hint: VideoContentHint) => applyScreenContentHint(entry, hint),
                    onScreenZoom: (action) => {
                      void handleScreenZoom(entry.id, action);
                    },
                    onSwitchMicDevice: (deviceId) => {
                      void switchMicDevice(entry, deviceId, audioEngine, handleTrackEnded).then(() => refreshDevices(false));
                    },
                    onUpdateSystemAudioOptions: (patch) =>
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({
                        ...s,
                        systemAudioOptions: { ...(s.systemAudioOptions ?? DEFAULT_SYSTEM_AUDIO_OPTIONS), ...patch },
                      })),
                    onRecaptureSystemAudio: () => {
                      const cur = entry.state$.value as AudioSourceState;
                      void recaptureSystemAudioSource(entry, cur.systemAudioOptions ?? DEFAULT_SYSTEM_AUDIO_OPTIONS, audioEngine, handleTrackEnded).catch(
                        (err) => {
                          if (!isAbortError(err)) store.setBanner({ kind: "error", text: `Audio re-pick failed: ${formatErr(err)}` });
                        },
                      );
                    },
                    onUpdateAudioRecording: (patch) => store.updateSourceState<AudioSourceState>(entry.id, (s) => ({ ...s, ...patch })),
                    onSetAudioGain: (gain) => {
                      const cur = entry.state$.value as AudioSourceState;
                      audioEngine.getBranch(entry.id)?.setGain(gain, cur.muted);
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({ ...s, gain }));
                    },
                    onSetAudioMuted: (muted) => {
                      const cur = entry.state$.value as AudioSourceState;
                      audioEngine.getBranch(entry.id)?.setGain(cur.gain, muted);
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({ ...s, muted }));
                    },
                    onSetAudioRecordProcessed: (recordProcessedGain) =>
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({ ...s, recordProcessedGain })),
                    onSetAudioMonitor: (enabled, sinkId) => {
                      void audioEngine.getBranch(entry.id)?.setMonitor(enabled, sinkId);
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({
                        ...s,
                        monitorEnabled: enabled,
                        monitorSinkId: sinkId,
                      }));
                    },
                    onApplyMicDsp: (dsp) => {
                      void applyMicDspSettings(entry, dsp);
                    },
                    onResetAudioClips: () => store.updateSourceState<AudioSourceState>(entry.id, (s) => ({ ...s, clipCount: 0 })),
                    onAudioMeterSample: (rmsDb, peakDb, clipped) =>
                      store.updateSourceState<AudioSourceState>(entry.id, (s) => ({
                        ...s,
                        rmsDb,
                        peakDb,
                        clipCount: clipped ? s.clipCount + 1 : s.clipCount,
                      })),
                    onVideoTelemetrySample: (width, height, droppedFrames) =>
                      store.updateSourceState(entry.id, (s) => {
                        if (s.kind !== "camera" && s.kind !== "screen") return s;
                        const nextW = width || s.width;
                        const nextH = height || s.height;
                        if (nextW === s.width && nextH === s.height && droppedFrames === s.droppedFrames) return s;
                        return { ...s, width: nextW, height: nextH, droppedFrames };
                      }),
                  }),
              )}
            </ul>
          `,
    ),
  );

  const template = html`
    <div class="app-component">
      ${TopBar({
        capabilities,
        allowMultipleExpanded$: store.allowMultipleExpanded$,
        outputFolder$: store.outputFolder$,
        transport$: store.transport$,
        armedCount$: store.armedCount$,
        cameraCount$: store.cameraCount$,
        onRefreshDevices: () => {
          void refreshDevices(true);
        },
        onAddCamera: () => {
          void handleAddCamera();
        },
        onAddScreen: () => {
          void handleAddScreen();
        },
        onAddMic: () => {
          void handleAddMic();
        },
        onAddSystemAudio: () => {
          void handleAddSystemAudio();
        },
        onRecordToggle: () => {
          void handleRecordToggle();
        },
        onPauseToggle: handlePauseToggle,
        onSnapAll: () => {
          void handleSnapAllCameras();
        },
        onToggleAllowMultiple: (allow) => store.setAllowMultipleExpanded(allow),
        onPickOutputFolder: () => {
          void handlePickOutputFolder();
        },
        onClearOutputFolder: () => store.setOutputFolder(null),
        onSelectAudioOutput: () => {
          void handleSelectAudioOutput();
        },
      })}
      ${observe(bannerView$)}

      <main class="main-scroll">
        ${observe(listView$)}
        ${OutputsPanel({
          takes$: store.takes$,
          photos$: store.photos$,
          hasOutputFolder$,
          onDownloadStem: (url, filename) => downloadObjectUrl(url, filename),
          onDownloadManifest: (json, sessionId) => downloadTextFile(json, `${sessionId}_session-manifest.json`),
          onDeleteTake: (sessionId) => store.removeTake(sessionId),
          onClearTakes: () => store.clearTakes(),
          onDownloadPhoto: (photo) => downloadObjectUrl(photo.objectUrl, photo.filename),
          onSaveAllPhotosToFolder: () => {
            const folder = store.outputFolder$.value;
            if (!folder) return;
            void savePhotosToFolder(store.photos$.value, folder).then((n) => {
              store.setBanner({ kind: "info", text: `Saved ${n} photo${n === 1 ? "" : "s"} to ${folder.name}` });
            });
          },
          onDeletePhoto: (id) => store.removePhoto(id),
          onClearPhotos: () => store.clearPhotos(),
        })}
      </main>

      <footer class="app-footer">
        <span class="mono muted">Space: Record/Stop · P: Snap All · Esc: Collapse</span>
      </footer>
    </div>
  `;

  return withEffect(template, initDevicesEffect$, deviceChangeEffect$, timerEffect$, keyboardEffect$, cleanupEffect$);
});

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function formatErr(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
