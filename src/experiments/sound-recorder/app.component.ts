import { html, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, Observable, combineLatest, distinctUntilChanged, interval, map, of, switchMap, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import "./style.css";
import "./app.component.css";
import { CapabilitiesProbeComponent } from "./capabilities-probe.component";
import { getDefaultSupportedMimeType, probeCapabilities } from "./capabilities-probe";
import { INITIAL_DEVICE_INVENTORY, enumerateAudioDevices, observeDeviceChanges, selectAudioOutputDevice, unlockAudioDevices } from "./device-manager";
import { pickOutputDirectory, triggerBrowserDownload } from "./file-export";
import { startParallelRecordingSession, type ActiveRecordingSession } from "./parallel-recorder";
import { RecordingsTrayComponent } from "./recordings-tray.component";
import { SourceCardComponent } from "./source-card.component";
import { createDisplayAudioSource, createMicSource, disposeAudioSource } from "./source-factory";
import { SourceToolbarComponent } from "./source-toolbar.component";
import { TransportBarComponent } from "./transport-bar.component";
import type {
  AudioSourceEntry,
  DeviceInventory,
  DirectoryTarget,
  DisplayCaptureOptions,
  RecorderConfig,
  RecordingSessionRecord,
  RecordingStem,
  TransportState,
} from "./types";

const INITIAL_TRANSPORT_STATE: TransportState = {
  status: "idle",
  sessionId: null,
  startedAtPerfMs: null,
  elapsedMs: 0,
  activeBytes: 0,
  activeTrackCount: 0,
  canPause: false,
  error: null,
};

const INITIAL_DIRECTORY_TARGET: DirectoryTarget = {
  handle: null,
  name: null,
  error: null,
};

const AppComponent = component(() => {
  const report = probeCapabilities();

  const devices$ = new BehaviorSubject<DeviceInventory>(INITIAL_DEVICE_INVENTORY);
  const sources$ = new BehaviorSubject<readonly AudioSourceEntry[]>([]);
  const recorderConfig$ = new BehaviorSubject<RecorderConfig>({
    engine: "media-recorder",
    mimeType: getDefaultSupportedMimeType(report),
    audioBitsPerSecond: 192000,
    audioBitrateMode: "variable",
    wavBitDepth: 16,
  });
  const transport$ = new BehaviorSubject<TransportState>(INITIAL_TRANSPORT_STATE);
  const sessions$ = new BehaviorSubject<readonly RecordingSessionRecord[]>([]);
  const globalSinkId$ = new BehaviorSubject<string>("");
  const directoryTarget$ = new BehaviorSubject<DirectoryTarget>(INITIAL_DIRECTORY_TARGET);
  const addError$ = new BehaviorSubject<string | null>(null);
  const addingBusy$ = new BehaviorSubject<boolean>(false);
  const outputPickStatus$ = new BehaviorSubject<string | null>(null);

  let activeRecording: ActiveRecordingSession | null = null;

  // Derived stable observables for child components
  const audioOutputs$ = devices$.pipe(map((inv) => inv.audioOutputs));
  const isRecording$ = transport$.pipe(
    map((t) => t.status !== "idle"),
    distinctUntilChanged(),
  );
  const armedCount$ = sources$.pipe(
    switchMap((list) =>
      list.length === 0 ? of(0) : combineLatest(list.map((entry) => entry.state$)).pipe(map((states) => states.filter((st) => st.armed && !st.ended).length)),
    ),
    distinctUntilChanged(),
  );

  // Actions
  const refreshDevices = async () => {
    const next = await enumerateAudioDevices();
    devices$.next(next);
  };

  const handleUnlockDevices = async () => {
    const next = await unlockAudioDevices();
    devices$.next(next);
  };

  const handleSelectAudioOutput = async () => {
    const { device, error } = await selectAudioOutputDevice();
    if (error) {
      outputPickStatus$.next(error);
      return;
    }
    if (!device) return;
    globalSinkId$.next(device.deviceId);
    outputPickStatus$.next(`Selected output via selectAudioOutput(): ${device.label || device.deviceId}`);
    await refreshDevices();
  };

  const handleAddMic = async (deviceId: string, deviceLabelHint: string) => {
    addError$.next(null);
    addingBusy$.next(true);
    try {
      const entry = await createMicSource({
        deviceId,
        deviceLabelHint,
        supportedConstraints: report.supportedConstraints,
      });
      sources$.next([...sources$.value, entry]);
      await refreshDevices();
    } catch (error) {
      addError$.next(`Add Microphone failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      addingBusy$.next(false);
    }
  };

  const handleAddDisplay = async (options: DisplayCaptureOptions) => {
    addError$.next(null);
    addingBusy$.next(true);
    try {
      const entry = await createDisplayAudioSource(options);
      sources$.next([...sources$.value, entry]);
    } catch (error) {
      addError$.next(`Capture System / App / Tab Audio failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      addingBusy$.next(false);
    }
  };

  const handleRemoveSource = (id: string) => {
    if (transport$.value.status !== "idle") return;
    const target = sources$.value.find((entry) => entry.id === id);
    if (!target) return;
    sources$.next(sources$.value.filter((entry) => entry.id !== id));
    disposeAudioSource(target);
  };

  const handleUpdateConfig = (patch: Partial<RecorderConfig>) => {
    recorderConfig$.next({ ...recorderConfig$.value, ...patch });
  };

  const handlePickDirectory = async () => {
    const result = await pickOutputDirectory();
    if (result.handle || result.error) {
      directoryTarget$.next(result);
    }
  };

  const handleClearDirectory = () => {
    directoryTarget$.next(INITIAL_DIRECTORY_TARGET);
  };

  const handleStartRecording = async () => {
    if (activeRecording) return;
    transport$.next({ ...INITIAL_TRANSPORT_STATE, error: null });

    try {
      const session = await startParallelRecordingSession({
        sources: sources$.value,
        config: recorderConfig$.value,
        onProgress: (activeBytes) => {
          transport$.next({
            ...transport$.value,
            activeBytes,
          });
        },
      });
      activeRecording = session;
      transport$.next({
        status: "recording",
        sessionId: session.sessionId,
        startedAtPerfMs: session.startedAtPerfMs,
        elapsedMs: 0,
        activeBytes: 0,
        activeTrackCount: session.trackCount,
        canPause: session.canPause,
        error: null,
      });
    } catch (error) {
      transport$.next({
        ...INITIAL_TRANSPORT_STATE,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePauseResume = () => {
    if (!activeRecording) return;
    if (transport$.value.status === "recording") {
      activeRecording.pause();
      transport$.next({
        ...transport$.value,
        status: "paused",
        elapsedMs: activeRecording.getElapsedMs(),
      });
    } else if (transport$.value.status === "paused") {
      activeRecording.resume();
      transport$.next({
        ...transport$.value,
        status: "recording",
      });
    }
  };

  const handleStopRecording = async () => {
    if (!activeRecording) return;
    const session = activeRecording;
    activeRecording = null;

    try {
      const record = await session.stop(directoryTarget$.value.handle);
      sessions$.next([record, ...sessions$.value]);
      transport$.next(INITIAL_TRANSPORT_STATE);
    } catch (error) {
      transport$.next({
        ...INITIAL_TRANSPORT_STATE,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleDownloadStem = (stem: RecordingStem) => {
    triggerBrowserDownload(stem.blob, stem.fileName);
  };

  const handleDownloadManifest = (session: RecordingSessionRecord) => {
    const blob = new Blob([session.manifestJson], { type: "application/json" });
    triggerBrowserDownload(blob, `${session.sessionId}__session-manifest.json`);
  };

  const handleDeleteStem = (sessionId: string, stemId: string) => {
    const nextSessions: RecordingSessionRecord[] = [];
    for (const session of sessions$.value) {
      if (session.sessionId !== sessionId) {
        nextSessions.push(session);
        continue;
      }
      const target = session.stems.find((s) => s.id === stemId);
      if (target) URL.revokeObjectURL(target.objectUrl);
      const remaining = session.stems.filter((s) => s.id !== stemId);
      if (remaining.length > 0) {
        nextSessions.push({ ...session, stems: remaining });
      }
    }
    sessions$.next(nextSessions);
  };

  const handleDeleteSession = (sessionId: string) => {
    const target = sessions$.value.find((s) => s.sessionId === sessionId);
    if (target) {
      for (const stem of target.stems) {
        URL.revokeObjectURL(stem.objectUrl);
      }
    }
    sessions$.next(sessions$.value.filter((s) => s.sessionId !== sessionId));
  };

  const handleClearAllSessions = () => {
    for (const session of sessions$.value) {
      for (const stem of session.stems) {
        URL.revokeObjectURL(stem.objectUrl);
      }
    }
    sessions$.next([]);
  };

  // Mounted effects
  const deviceInventoryEffect$ = new Observable<void>(() => {
    void refreshDevices();
    const sub = observeDeviceChanges().subscribe(() => {
      void refreshDevices();
    });
    return () => sub.unsubscribe();
  });

  const recordingTimerEffect$ = transport$.pipe(
    map((t) => t.status),
    switchMap((status) => (status === "recording" ? interval(100) : EMPTY)),
    tap(() => {
      if (!activeRecording) return;
      transport$.next({
        ...transport$.value,
        elapsedMs: activeRecording.getElapsedMs(),
        activeBytes: activeRecording.getTotalBytes(),
      });
    }),
  );

  const cleanupOnUnmountEffect$ = new Observable<void>(() => {
    return () => {
      for (const entry of sources$.value) {
        disposeAudioSource(entry);
      }
      for (const session of sessions$.value) {
        for (const stem of session.stems) {
          URL.revokeObjectURL(stem.objectUrl);
        }
      }
    };
  });

  // Sources grid view (uses repeat with stable AudioSourceEntry references)
  const sourcesView$ = sources$.pipe(
    map((list) =>
      list.length === 0
        ? html`
            <div class="empty-sources">
              <h2>No Audio Sources Active</h2>
              <p>
                Add one or more microphones (including virtual loopback monitors) and/or capture System, Window, or Tab audio in parallel. Each armed source
                records to its own independent stem file.
              </p>
            </div>
          `
        : html`
            <div class="sources-grid">
              ${repeat(
                list,
                (entry) => entry.id,
                (entry) =>
                  SourceCardComponent({
                    entry,
                    audioOutputs$,
                    globalSinkId$,
                    supportedConstraints: report.supportedConstraints,
                    setSinkIdSupported: report.apis.htmlMediaElementSetSinkId,
                    isRecording$,
                    onRemove: handleRemoveSource,
                  }),
              )}
            </div>
          `,
    ),
  );

  const template = html`
    <div class="app-component">
      <header class="app-header">
        <div class="header-left">
          <a class="back-link" href=${import.meta.env.BASE_URL}>← Prototypes</a>
          <h1>Sound Recorder Prototype</h1>
          <span class="subtitle">Multi-source parallel mic + system/window/tab capture • MediaRecorder &amp; Lossless PCM WAV</span>
        </div>
      </header>

      ${TransportBarComponent({
        report,
        config$: recorderConfig$,
        transport$,
        armedCount$,
        devices$,
        globalSinkId$,
        directoryTarget$,
        onUpdateConfig: handleUpdateConfig,
        onGlobalSinkChange: (sinkId) => globalSinkId$.next(sinkId),
        onPickDirectory: () => void handlePickDirectory(),
        onClearDirectory: handleClearDirectory,
        onStartRecording: () => void handleStartRecording(),
        onPauseResume: handlePauseResume,
        onStopRecording: () => void handleStopRecording(),
      })}

      <main class="workspace-layout">
        <section class="sources-pane" aria-label="Audio Sources">
          ${SourceToolbarComponent({
            devices$,
            getDisplayMediaSupported: report.apis.getDisplayMedia,
            addError$,
            busy$: addingBusy$,
            onAddMic: (deviceId, hint) => void handleAddMic(deviceId, hint),
            onAddDisplay: (opts) => void handleAddDisplay(opts),
            onUnlockDevices: () => void handleUnlockDevices(),
          })}
          ${observe(sourcesView$)}
        </section>

        <aside class="side-pane" aria-label="Recordings and API Probe">
          ${RecordingsTrayComponent({
            sessions$,
            globalSinkId$,
            onDownloadStem: handleDownloadStem,
            onDownloadManifest: handleDownloadManifest,
            onDeleteStem: handleDeleteStem,
            onDeleteSession: handleDeleteSession,
            onClearAll: handleClearAllSessions,
          })}
          ${CapabilitiesProbeComponent({
            report,
            devices$,
            outputPickStatus$,
            onUnlockDevices: () => void handleUnlockDevices(),
            onRefreshDevices: () => void refreshDevices(),
            onSelectAudioOutput: () => void handleSelectAudioOutput(),
          })}
        </aside>
      </main>
    </div>
  `;

  return withEffect(template, deviceInventoryEffect$, recordingTimerEffect$, cleanupOnUnmountEffect$);
});

const mountRoot = document.querySelector<HTMLDivElement>("#app");
if (mountRoot) {
  render(AppComponent(), mountRoot);
}
