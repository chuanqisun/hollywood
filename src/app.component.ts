import { html, nothing, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, combineLatest, distinctUntilChanged, fromEvent, interval, map, Observable, switchMap, tap } from "rxjs";
import { DEFAULT_SYSTEM_AUDIO_OPTIONS } from "./core/audio-constraints";
import type { CameraControlKey } from "./core/camera-constraints";
import { probeEnvironmentCapabilities } from "./core/capabilities";
import { createParallelRecorder } from "./core/parallel-recorder";
import { exportOutputsToDirectory, loadVaultIndex, saveVaultIndex } from "./core/output-feed";
import { DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./core/screen-options";
import { createRecorderStore, pickNextUnopenedDeviceId } from "./core/store";
import type {
  AudioSourceState,
  CameraSourceState,
  CapturedPhoto,
  OutputFeedItem,
  RecordedStem,
  RecordedTake,
  ScreenSourceState,
  VideoContentHint,
} from "./core/types";
import { OutputsPanel } from "./components/outputs-panel.component";
import { SourceRow } from "./components/source-row.component";
import { TopBar } from "./components/top-bar.component";
import { createAudioEngine } from "./media/audio-engine";
import { captureStillFromCamera, captureStillFromVideoElement, captureVideoBlobThumbnail } from "./media/canvas-transform";
import { enumerateMediaDevices, observeDeviceChanges, selectAudioOutputDevice, unlockDevicePermissions, type DeviceInventory } from "./media/devices";
import {
  clearExportFolderHandle,
  downloadBlob,
  downloadTextFile,
  ensureFolderWritePermission,
  loadExportFolderHandle,
  openMediaInNewTab,
  pickOutputFolder,
  revokeOpenedPreviewUrls,
  saveExportFolderHandle,
} from "./media/file-export";
import {
  applyCameraControlValue,
  applyCameraDimensions,
  applyMicDspSettings,
  applyScreenContentHint,
  openCameraSource,
  openMicSource,
  openScreenSource,
  recaptureScreenSource,
  recaptureSystemAudioSource,
  resetCameraHardwareControls,
  stopSourceEntry,
  switchCameraDeviceOrPtz,
  switchMicDevice,
} from "./media/media-sources";
import { createBrowserVaultStorage } from "./media/opfs-storage";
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
  const footerDrawer$ = new BehaviorSubject<"none" | "notifications" | "help">("none");
  const vaultKind$ = new BehaviorSubject<"opfs" | "memory">("opfs");
  const exportingStatus$ = new BehaviorSubject<string | null>(null);
  const vaultPromise = createBrowserVaultStorage();
  const pendingPhotoBlobs = new Map<string, Promise<Blob | null>>();

  const cameras$ = devices$.pipe(map((d) => d.cameras));
  const mics$ = devices$.pipe(map((d) => d.mics));
  const speakers$ = devices$.pipe(map((d) => d.speakers));
  const exportFolderName$ = store.outputFolder$.pipe(
    map((f) => f?.name ?? null),
    distinctUntilChanged(),
  );
  const toggleFooterDrawer = (panel: "notifications" | "help"): void => {
    footerDrawer$.next(footerDrawer$.value === panel ? "none" : panel);
  };

  const refreshStorageEstimate = async (): Promise<void> => {
    try {
      const vault = await vaultPromise;
      const usage = await vault.estimateUsage();
      store.setStorageUsage(usage);
    } catch {
      // Non-fatal
    }
  };

  const persistOutputsIndex = async (): Promise<void> => {
    try {
      const vault = await vaultPromise;
      await saveVaultIndex(vault, store.outputs$.value);
      await refreshStorageEstimate();
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Failed to save storage index: ${formatErr(err)}` });
    }
  };

  const recorder = createParallelRecorder({
    factory: recorderFactory,
    isMimeSupported: (mime) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime),
    captureVideoBlobThumbnail,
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
      store.pushNotification({ kind: "error", text: `Device enumeration failed: ${formatErr(err)}` });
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
      store.pushNotification({ kind: "info", text: `Added camera: ${entry.state$.value.label}` });
      void refreshDevices(false);
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Camera error: ${formatErr(err)}` });
    }
  };

  const handleAddScreen = async (): Promise<void> => {
    try {
      const { screenEntry, audioEntry } = await openScreenSource({
        captureOptions: {
          ...DEFAULT_SCREEN_CAPTURE_OPTIONS,
          ...store.displayAudioPrefs$.value,
        },
        audioEngine,
        defaults: store.recordingDefaults,
        onTrackEnded: handleTrackEnded,
      });
      store.addSource(screenEntry);
      if (audioEntry) {
        store.addSource(audioEntry);
        store.pushNotification({ kind: "info", text: `Added screen (${screenEntry.state$.value.label}) + audio` });
      } else {
        store.pushNotification({ kind: "info", text: `Added screen: ${screenEntry.state$.value.label}` });
      }
    } catch (err) {
      if (!isAbortError(err)) {
        store.pushNotification({ kind: "error", text: `Screen capture error: ${formatErr(err)}` });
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
      store.pushNotification({ kind: "info", text: `Added microphone: ${entry.state$.value.label}` });
      void refreshDevices(false);
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Microphone error: ${formatErr(err)}` });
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
        const vault = await vaultPromise;
        const started = await recorder.start(store.sources$.value, {
          timesliceMs: store.recordingDefaults.timesliceMs,
          vault,
        });
        store.setTransport({
          status: "recording",
          sessionId: started.sessionId,
          elapsedMs: 0,
          totalBytes: 0,
          activeStemCount: started.stemCount,
        });
        store.pushNotification({
          kind: "info",
          text: `Recording started (${started.stemCount} parallel stem${started.stemCount === 1 ? "" : "s"} → ${vault.kind === "opfs" ? "OPFS" : "memory"})`,
        });
      } catch (err) {
        store.pushNotification({ kind: "error", text: `Failed to start recording: ${formatErr(err)}` });
      }
      return;
    }

    store.setTransport({ status: "stopping" });
    try {
      const take = await recorder.stop();
      if (take) {
        store.addTake(take);
        await persistOutputsIndex();
        store.pushNotification({
          kind: "info",
          text: `Saved ${take.stems.length} parallel stem${take.stems.length === 1 ? "" : "s"} to ${take.outputFolderName ?? "local storage"}.`,
        });
      }
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Stop recording failed: ${formatErr(err)}` });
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
      const staged =
        state.kind === "camera"
          ? await captureStillFromCamera(entry.stream$.value, state, videoEl)
          : state.kind === "screen"
            ? await captureStillFromVideoElement(state.id, state.label, entry.stream$.value, state.transform, videoEl, state.photoFormat)
            : null;
      if (!staged) return;

      if (state.kind === "camera") {
        store.updateSourceState<CameraSourceState>(sourceId, (s) => ({ ...s, lastSnapAt: Date.now() }));
      }

      const { initialPhoto, finalizeBlob } = staged;
      // Show photo immediately with its instant thumbnail while worker encodes & OPFS writes in background
      store.addPhoto(initialPhoto);

      const persistPromise = (async (): Promise<Blob | null> => {
        try {
          const encoded = await finalizeBlob;
          const stillPresent = store.outputs$.value.some((item) => item.id === initialPhoto.id);
          if (!stillPresent) return null;

          const vault = await vaultPromise;
          const opfsPath = `photos/${initialPhoto.filename}`;
          await vault.writeFile(opfsPath, encoded.blob);

          if (!store.outputs$.value.some((item) => item.id === initialPhoto.id)) {
            await vault.deletePath(opfsPath);
            return null;
          }

          store.updatePhoto(initialPhoto.id, (prev) => ({
            ...prev,
            width: encoded.width || prev.width,
            height: encoded.height || prev.height,
            mimeType: encoded.mimeType || prev.mimeType,
            sizeBytes: encoded.blob.size,
            opfsPath,
          }));
          await persistOutputsIndex();
          store.pushNotification({
            kind: "info",
            text: `Captured ${initialPhoto.filename} (${encoded.width}×${encoded.height} via ${initialPhoto.engineUsed})`,
          });
          return encoded.blob;
        } catch (err) {
          store.removeOutput(initialPhoto.id);
          store.pushNotification({ kind: "error", text: `Snap encode/save failed: ${formatErr(err)}` });
          return null;
        } finally {
          pendingPhotoBlobs.delete(initialPhoto.id);
        }
      })();

      pendingPhotoBlobs.set(initialPhoto.id, persistPromise);
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Snap failed: ${formatErr(err)}` });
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
      await saveExportFolderHandle(folder);
      store.pushNotification({ kind: "info", text: `Batch export folder set: ${folder.name}` });
    } catch (err) {
      if (!isAbortError(err)) {
        store.pushNotification({ kind: "error", text: `Folder picker failed: ${formatErr(err)}` });
      }
    }
  };

  const handleClearOutputFolder = (): void => {
    store.setOutputFolder(null);
    void clearExportFolderHandle();
    store.pushNotification({ kind: "info", text: "Cleared saved export folder" });
  };

  const handleOpenStem = (stem: RecordedStem): void => {
    void openMediaInNewTab(async () => {
      if (!stem.opfsPath) return null;
      const vault = await vaultPromise;
      return vault.readBlob(stem.opfsPath, stem.mimeType);
    })
      .then((opened) => {
        if (!opened) store.pushNotification({ kind: "error", text: `File unavailable in storage: ${stem.filename}` });
      })
      .catch((err) => {
        store.pushNotification({ kind: "error", text: `Failed to open ${stem.filename}: ${formatErr(err)}` });
      });
  };

  const loadPhotoBlob = async (photo: CapturedPhoto): Promise<Blob | null> => {
    const inFlight = pendingPhotoBlobs.get(photo.id);
    if (inFlight) {
      const pendingBlob = await inFlight;
      if (pendingBlob) return pendingBlob;
    }
    const latest = store.outputs$.value.find((item) => item.kind === "photo" && item.id === photo.id);
    const resolvedPhoto = latest?.kind === "photo" ? latest.photo : photo;
    if (resolvedPhoto.opfsPath) {
      const vault = await vaultPromise;
      return vault.readBlob(resolvedPhoto.opfsPath, resolvedPhoto.mimeType);
    }
    return resolvedPhoto.blob;
  };

  const handleOpenPhoto = (photo: CapturedPhoto): void => {
    void openMediaInNewTab(() => loadPhotoBlob(photo))
      .then((opened) => {
        if (!opened) store.pushNotification({ kind: "error", text: `Photo unavailable in storage: ${photo.filename}` });
      })
      .catch((err) => {
        store.pushNotification({ kind: "error", text: `Failed to open ${photo.filename}: ${formatErr(err)}` });
      });
  };

  const handleDownloadStem = async (stem: RecordedStem): Promise<void> => {
    try {
      const vault = await vaultPromise;
      const blob = stem.opfsPath ? await vault.readBlob(stem.opfsPath, stem.mimeType) : null;
      if (!blob) {
        store.pushNotification({ kind: "error", text: `File unavailable in storage: ${stem.filename}` });
        return;
      }
      downloadBlob(blob, stem.filename);
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Download failed: ${formatErr(err)}` });
    }
  };

  const handleDownloadPhoto = async (photo: CapturedPhoto): Promise<void> => {
    try {
      const blob = await loadPhotoBlob(photo);
      if (!blob) {
        store.pushNotification({ kind: "error", text: `Photo unavailable in storage: ${photo.filename}` });
        return;
      }
      downloadBlob(blob, photo.filename);
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Download failed: ${formatErr(err)}` });
    }
  };

  const handleExportOutputs = async (items: readonly OutputFeedItem[]): Promise<void> => {
    if (items.length === 0 || exportingStatus$.value !== null) return;
    try {
      if (pendingPhotoBlobs.size > 0) {
        await Promise.allSettled(pendingPhotoBlobs.values());
      }
      const idSet = new Set(items.map((item) => item.id));
      const resolvedItems = store.outputs$.value.filter((item) => idSet.has(item.id));
      if (resolvedItems.length === 0) return;

      let folder = store.outputFolder$.value;
      if (!folder) {
        folder = await pickOutputFolder();
        store.setOutputFolder(folder);
        await saveExportFolderHandle(folder);
      } else {
        const granted = await ensureFolderWritePermission(folder);
        if (!granted) {
          folder = await pickOutputFolder();
          store.setOutputFolder(folder);
          await saveExportFolderHandle(folder);
        }
      }

      const vault = await vaultPromise;
      exportingStatus$.next("Exporting…");
      const result = await exportOutputsToDirectory(resolvedItems, vault, folder, (progress) => {
        if (progress.totalFiles > 0) {
          exportingStatus$.next(`Exporting ${progress.completedFiles}/${progress.totalFiles}…`);
        }
      });

      store.pushNotification({
        kind: "info",
        text: `Exported ${result.exportedFiles} file${result.exportedFiles === 1 ? "" : "s"} to ${folder.name}${result.skippedFiles > 0 ? ` (${result.skippedFiles} missing)` : ""}.`,
      });
    } catch (err) {
      if (!isAbortError(err)) {
        store.pushNotification({ kind: "error", text: `Batch export failed: ${formatErr(err)}` });
      }
    } finally {
      exportingStatus$.next(null);
    }
  };

  const handleDeleteOutput = async (id: string): Promise<void> => {
    const removed = store.removeOutput(id);
    if (!removed) return;
    try {
      const vault = await vaultPromise;
      if (removed.kind === "photo") {
        if (removed.photo.opfsPath) await vault.deletePath(removed.photo.opfsPath);
      } else {
        await vault.deletePath(`takes/${removed.take.sessionId}`);
      }
      await persistOutputsIndex();
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Delete failed: ${formatErr(err)}` });
    }
  };

  const handleDeleteStem = async (sessionId: string, stemId: string): Promise<void> => {
    const { removedStem, takeRemoved } = store.removeStemFromTake(sessionId, stemId);
    if (!removedStem) return;
    try {
      const vault = await vaultPromise;
      if (takeRemoved) {
        await vault.deletePath(`takes/${sessionId}`);
      } else if (removedStem.opfsPath) {
        await vault.deletePath(removedStem.opfsPath);
      }
      await persistOutputsIndex();
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Delete stem failed: ${formatErr(err)}` });
    }
  };

  const handleClearAllOutputs = async (): Promise<void> => {
    store.clearOutputs();
    revokeOpenedPreviewUrls();
    try {
      const vault = await vaultPromise;
      await vault.clearAll();
      await refreshStorageEstimate();
      store.pushNotification({ kind: "info", text: "Cleared all recordings from local storage." });
    } catch (err) {
      store.pushNotification({ kind: "error", text: `Clear storage failed: ${formatErr(err)}` });
    }
  };

  const handleSelectAudioOutput = async (): Promise<void> => {
    try {
      const selected = await selectAudioOutputDevice();
      if (selected) {
        await refreshDevices(false);
        store.pushNotification({ kind: "info", text: `Audio output available: ${selected.label}` });
      }
    } catch (err) {
      if (!isAbortError(err)) {
        store.pushNotification({ kind: "error", text: `Output selection failed: ${formatErr(err)}` });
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
      store.pushNotification({ kind: "error", text: `Tab zoom failed: ${formatErr(err)}` });
    }
  };

  const initDevicesEffect$ = new Observable<void>(() => {
    void refreshDevices(false);
    void (async () => {
      try {
        const vault = await vaultPromise;
        vaultKind$.next(vault.kind);
        const restored = await loadVaultIndex(vault);
        if (restored.length > 0) {
          store.hydrateOutputs(restored);
        }
        await refreshStorageEstimate();
      } catch {
        // Non-fatal
      }
      try {
        const savedFolder = await loadExportFolderHandle();
        if (savedFolder) {
          store.setOutputFolder(savedFolder);
        }
      } catch {
        // Non-fatal
      }
    })();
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
        if (footerDrawer$.value !== "none") {
          footerDrawer$.next("none");
        } else {
          store.collapseAll();
        }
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
    const onBeforeUnload = () => revokeOpenedPreviewUrls();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      for (const entry of store.sources$.value) {
        stopSourceEntry(entry, audioEngine);
      }
      revokeOpenedPreviewUrls();
      audioEngine.dispose();
    };
  });

  const footerDrawerView$ = combineLatest([footerDrawer$, store.notifications$]).pipe(
    map(([drawer, notifications]) => {
      if (drawer === "none") return nothing;
      if (drawer === "notifications") {
        return html`
          <div class="footer-drawer">
            <div class="footer-drawer-head">
              <strong>Notifications (${notifications.length})</strong>
              <div class="footer-drawer-actions">
                ${notifications.length > 0 ? html`<button type="button" @click=${() => store.clearNotifications()}>Clear</button>` : nothing}
                <button type="button" title="Close notifications" @click=${() => footerDrawer$.next("none")}>×</button>
              </div>
            </div>
            ${
              notifications.length === 0
                ? html`<p class="muted drawer-empty">No messages yet.</p>`
                : html`
                    <ul class="notification-list">
                      ${notifications.map(
                        (item) => html`
                          <li class=${item.kind === "error" ? "is-error" : ""}>
                            <span class="mono muted">${formatClockTime(item.timestampMs)}</span>
                            <span>${item.text}</span>
                          </li>
                        `,
                      )}
                    </ul>
                  `
            }
          </div>
        `;
      }
      return html`
        <div class="footer-drawer">
          <div class="footer-drawer-head">
            <strong>Keyboard &amp; Controls Help</strong>
            <button type="button" title="Close help" @click=${() => footerDrawer$.next("none")}>×</button>
          </div>
          <ul class="help-list">
            <li><kbd class="mono">Space</kbd><span>Start or stop parallel recording of all armed sources</span></li>
            <li><kbd class="mono">P</kbd><span>Capture still photos from all active cameras</span></li>
            <li><kbd class="mono">Esc</kbd><span>Close bottom panel, or collapse all expanded source rows</span></li>
            <li><kbd class="mono">Shift + Click</kbd><span>Click a source row header to keep multiple sources expanded</span></li>
            <li><kbd class="mono">Drag preview</kbd><span>Draw a sharpness &amp; exposure measuring reticle on a camera preview</span></li>
            <li><kbd class="mono">Scroll / Shift+Scroll</kbd><span>Fine or 5× step adjustment on Focus &amp; Exposure vertical sliders</span></li>
          </ul>
        </div>
      `;
    }),
  );

  const footerLatestView$ = combineLatest([store.notifications$, footerDrawer$]).pipe(
    map(([notifications, drawer]) => {
      const latest = notifications[0] ?? null;
      const expanded = drawer === "notifications";
      if (!latest) {
        return html`
          <button
            type="button"
            class="footer-btn footer-status muted"
            title="Click to expand notification history"
            @click=${() => toggleFooterDrawer("notifications")}
          >
            <span>${expanded ? "▾" : "▴"}</span>
            <span>Ready</span>
          </button>
        `;
      }
      return html`
        <button
          type="button"
          class=${latest.kind === "error" ? "footer-btn footer-status is-error" : "footer-btn footer-status"}
          title=${`${latest.text} — click to ${expanded ? "collapse" : "expand"} message history (${notifications.length})`}
          @click=${() => toggleFooterDrawer("notifications")}
        >
          <span class="muted">${expanded ? "▾" : "▴"}</span>
          <span class="status-text">${latest.text}</span>
          ${notifications.length > 1 ? html`<span class="mono muted">(${notifications.length})</span>` : nothing}
        </button>
      `;
    }),
  );

  const listView$ = store.sources$.pipe(
    map((entries) =>
      entries.length === 0
        ? html`
            <div class="empty-state">
              <p>No active sources. Add one or more cameras, screens (with optional tab/system audio), or microphones above.</p>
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
                    onRecaptureScreen: () => {
                      void recaptureScreenSource(entry, {
                        captureOptions: {
                          ...DEFAULT_SCREEN_CAPTURE_OPTIONS,
                          ...store.displayAudioPrefs$.value,
                        },
                        audioEngine,
                        defaults: store.recordingDefaults,
                        onTrackEnded: handleTrackEnded,
                      })
                        .then(({ newAudioEntry }) => {
                          if (newAudioEntry) store.addSource(newAudioEntry);
                        })
                        .catch((err) => {
                          if (!isAbortError(err)) store.pushNotification({ kind: "error", text: `Screen re-pick failed: ${formatErr(err)}` });
                        });
                    },
                    onUpdateScreenRecording: (patch) => store.updateSourceState<ScreenSourceState>(entry.id, (s) => ({ ...s, ...patch })),
                    onSetScreenContentHint: (hint: VideoContentHint) => applyScreenContentHint(entry, hint),
                    onScreenZoom: (action) => {
                      void handleScreenZoom(entry.id, action);
                    },
                    onSwitchMicDevice: (deviceId) => {
                      void switchMicDevice(entry, deviceId, audioEngine, handleTrackEnded).then(() => refreshDevices(false));
                    },
                    onRecaptureSystemAudio: () => {
                      void recaptureSystemAudioSource(
                        entry,
                        {
                          ...DEFAULT_SYSTEM_AUDIO_OPTIONS,
                          ...store.displayAudioPrefs$.value,
                        },
                        audioEngine,
                        handleTrackEnded,
                      ).catch((err) => {
                        if (!isAbortError(err)) store.pushNotification({ kind: "error", text: `Audio re-pick failed: ${formatErr(err)}` });
                      });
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
        displayAudioPrefs$: store.displayAudioPrefs$,
        outputFolder$: store.outputFolder$,
        storageUsage$: store.storageUsage$,
        vaultKind$,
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
        onRecordToggle: () => {
          void handleRecordToggle();
        },
        onPauseToggle: handlePauseToggle,
        onSnapAll: () => {
          void handleSnapAllCameras();
        },
        onToggleAllowMultiple: (allow) => store.setAllowMultipleExpanded(allow),
        onUpdateDisplayAudioPrefs: (patch) => store.setDisplayAudioPrefs(patch),
        onPickOutputFolder: () => {
          void handlePickOutputFolder();
        },
        onClearOutputFolder: handleClearOutputFolder,
        onSelectAudioOutput: () => {
          void handleSelectAudioOutput();
        },
      })}

      <main class="main-scroll">
        ${observe(listView$)}
        ${OutputsPanel({
          outputs$: store.outputs$,
          exportFolderName$,
          exportingStatus$,
          canBatchExport: capabilities.showDirectoryPicker,
          onOpenStem: handleOpenStem,
          onOpenPhoto: handleOpenPhoto,
          onDownloadStem: (stem) => {
            void handleDownloadStem(stem);
          },
          onDownloadPhoto: (photo) => {
            void handleDownloadPhoto(photo);
          },
          onDownloadManifest: (take: RecordedTake) => downloadTextFile(take.manifestJson, `${take.sessionId}_session-manifest.json`),
          onExportAll: () => {
            void handleExportOutputs(store.outputs$.value);
          },
          onExportItem: (item) => {
            void handleExportOutputs([item]);
          },
          onDeleteOutput: (id) => {
            void handleDeleteOutput(id);
          },
          onDeleteStem: (sessionId, stemId) => {
            void handleDeleteStem(sessionId, stemId);
          },
          onClearAll: () => {
            void handleClearAllOutputs();
          },
        })}
      </main>

      <footer class="app-footer">
        ${observe(footerDrawerView$)}
        <div class="footer-bar">
          ${observe(footerLatestView$)}
          <button
            type="button"
            class="footer-btn footer-help mono muted"
            title="Show keyboard shortcuts and controls help"
            @click=${() => toggleFooterDrawer("help")}
          >
            help
          </button>
        </div>
      </footer>
    </div>
  `;

  return withEffect(template, initDevicesEffect$, deviceChangeEffect$, timerEffect$, keyboardEffect$, cleanupEffect$);
});

function formatClockTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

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
