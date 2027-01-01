import { html, nothing, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, Observable, combineLatest, distinctUntilChanged, interval, map, of, switchMap, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import "./app.component.css";
import { probeCapabilities, selectPreferredAudioMimeType, selectPreferredVideoMimeType } from "./capabilities";
import { CaptureOptions } from "./capture-options.component";
import { CapabilityProbe } from "./capability-probe.component";
import { createRecordingEngine } from "./recording-engine";
import { RecordingsPanel } from "./recordings-panel.component";
import { RegionLab } from "./region-lab.component";
import "./style.css";
import { SurfaceCard } from "./surface-card.component";
import { captureDisplaySurface, stopSurfaceTracks } from "./surface-capture";
import { TransportBar } from "./transport-bar.component";
import {
  DEFAULT_CAPTURE_CONFIG,
  type CaptureConfig,
  type FileSystemDirectoryHandleLike,
  type RecordedArtifact,
  type RecorderConfig,
  type SessionManifest,
  type SessionStatus,
  type SurfaceEntry,
} from "./types";

type SideTab = "recordings" | "probe";

interface DirectoryPickerGlobal {
  readonly showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandleLike>;
}

const ScreenRecorderApp = component(() => {
  // 1. Capabilities probe & recording engine
  const capabilities = probeCapabilities();
  const engine = createRecordingEngine();
  const videoElements = new Map<string, HTMLVideoElement>();
  let regionTargetEl: HTMLElement | null = null;
  let surfaceSequence = 0;

  // 2. Hoisted shared state
  const captureConfig$ = new BehaviorSubject<CaptureConfig>({ ...DEFAULT_CAPTURE_CONFIG });
  const recorderConfig$ = new BehaviorSubject<RecorderConfig>({
    videoMimeType: selectPreferredVideoMimeType(capabilities.videoCodecs),
    audioMimeType: selectPreferredAudioMimeType(capabilities.audioCodecs),
    videoBitsPerSecond: 10_000_000,
    timesliceMs: 1000,
  });
  const surfaces$ = new BehaviorSubject<readonly SurfaceEntry[]>([]);
  const sessionStatus$ = new BehaviorSubject<SessionStatus>("idle");
  const elapsedMs$ = new BehaviorSubject(0);
  const isCapturing$ = new BehaviorSubject(false);
  const outputDir$ = new BehaviorSubject<FileSystemDirectoryHandleLike | null>(null);
  const artifacts$ = new BehaviorSubject<readonly RecordedArtifact[]>([]);
  const latestManifest$ = new BehaviorSubject<SessionManifest | null>(null);
  const sideTab$ = new BehaviorSubject<SideTab>("probe");
  const sideOpen$ = new BehaviorSubject(true);
  const bannerMessage$ = new BehaviorSubject<{ readonly kind: "error" | "info"; readonly text: string } | null>(null);

  // 3. Derived streams (stable references for child components)
  const isRecordingSession$ = sessionStatus$.pipe(
    map((s) => s !== "idle"),
    distinctUntilChanged(),
  );
  const outputFolderName$ = outputDir$.pipe(
    map((dir) => dir?.name ?? null),
    distinctUntilChanged(),
  );
  const armedLiveCount$ = surfaces$.pipe(
    switchMap((list) =>
      list.length === 0
        ? of(0)
        : combineLatest(list.map((item) => item.state$)).pipe(map((states) => states.filter((s) => s.armed && s.status !== "ended").length)),
    ),
    distinctUntilChanged(),
  );
  const surfaceCountLabel$ = surfaces$.pipe(map((list) => `${list.length} surface${list.length === 1 ? "" : "s"}`));
  const recordingsTabLabel$ = artifacts$.pipe(map((list) => `Recordings (${list.length})`));
  const workspaceClass$ = sideOpen$.pipe(map((open) => (open ? "workspace" : "workspace is-side-collapsed")));
  const sideToggleLabel$ = sideOpen$.pipe(map((open) => (open ? "Hide Side Panel" : "Show Probe / Recordings")));
  const recordingsTabClass$ = sideTab$.pipe(map((t) => (t === "recordings" ? "is-active" : "")));
  const probeTabClass$ = sideTab$.pipe(map((t) => (t === "probe" ? "is-active" : "")));

  // 4. High-level actions
  const handleAddSurface = async (): Promise<void> => {
    if (isCapturing$.value) return;
    isCapturing$.next(true);
    bannerMessage$.next(null);
    try {
      const nextSeq = surfaceSequence + 1;
      const entry = await captureDisplaySurface(captureConfig$.value, nextSeq);
      surfaceSequence = nextSeq;
      surfaces$.next([...surfaces$.value, entry]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.toLowerCase().includes("cancel") && !(err instanceof DOMException && err.name === "NotAllowedError")) {
        bannerMessage$.next({ kind: "error", text: `Capture failed: ${message}` });
      } else {
        bannerMessage$.next({ kind: "info", text: `Picker dismissed (${message}).` });
      }
    } finally {
      isCapturing$.next(false);
    }
  };

  const handleStopAll = async (): Promise<void> => {
    if (!engine.isActive()) return;
    try {
      const result = await engine.stop();
      sessionStatus$.next("idle");
      elapsedMs$.next(0);
      if (result) {
        artifacts$.next([...result.artifacts, ...artifacts$.value]);
        latestManifest$.next(result.manifest);
        sideTab$.next("recordings");
        sideOpen$.next(true);
        if (result.manifestSavedToDisk) {
          bannerMessage$.next({
            kind: "info",
            text: `Saved ${result.artifacts.length} file(s) and session-manifest.json to "${outputDir$.value?.name ?? "folder"}".`,
          });
        }
      }
    } catch (err) {
      sessionStatus$.next("idle");
      bannerMessage$.next({ kind: "error", text: `Stop recording failed: ${formatError(err)}` });
    }
  };

  const handleRecordAll = async (): Promise<void> => {
    bannerMessage$.next(null);
    try {
      await engine.start({
        surfaces: surfaces$.value,
        config: recorderConfig$.value,
        outputDirectory: outputDir$.value,
        getVideoElement: (id) => videoElements.get(id) ?? null,
        onAllSurfacesEnded: () => {
          void handleStopAll();
        },
        onError: (msg) => bannerMessage$.next({ kind: "error", text: msg }),
      });
      elapsedMs$.next(0);
      sessionStatus$.next("recording");
    } catch (err) {
      sessionStatus$.next("idle");
      bannerMessage$.next({ kind: "error", text: `Start recording failed: ${formatError(err)}` });
    }
  };

  const handleTogglePause = (): void => {
    if (sessionStatus$.value === "recording") {
      engine.pause();
      sessionStatus$.next("paused");
    } else if (sessionStatus$.value === "paused") {
      engine.resume();
      sessionStatus$.next("recording");
    }
  };

  const handleSurfaceEnded = (id: string): void => {
    if (engine.isActive()) {
      void engine.handleSurfaceEnded(id);
    }
  };

  const handleRemoveSurface = async (id: string): Promise<void> => {
    const entry = surfaces$.value.find((s) => s.id === id);
    if (!entry) return;
    if (engine.isActive()) {
      await engine.handleSurfaceEnded(id);
    }
    stopSurfaceTracks(entry);
    videoElements.delete(id);
    surfaces$.next(surfaces$.value.filter((s) => s.id !== id));
  };

  const handlePickOutputFolder = async (): Promise<void> => {
    const pickerHost = globalThis as unknown as DirectoryPickerGlobal;
    if (typeof pickerHost.showDirectoryPicker !== "function") {
      bannerMessage$.next({ kind: "error", text: "window.showDirectoryPicker is unsupported in this browser." });
      return;
    }
    try {
      const dir = await pickerHost.showDirectoryPicker({ mode: "readwrite" });
      outputDir$.next(dir);
      bannerMessage$.next({ kind: "info", text: `Output folder selected: ${dir.name}` });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        bannerMessage$.next({ kind: "error", text: `Folder selection failed: ${formatError(err)}` });
      }
    }
  };

  const handleDeleteArtifact = (id: string): void => {
    const target = artifacts$.value.find((a) => a.id === id);
    if (target?.blobUrl) URL.revokeObjectURL(target.blobUrl);
    artifacts$.next(artifacts$.value.filter((a) => a.id !== id));
  };

  const handleClearArtifacts = (): void => {
    for (const item of artifacts$.value) {
      if (item.blobUrl) URL.revokeObjectURL(item.blobUrl);
    }
    artifacts$.next([]);
    latestManifest$.next(null);
  };

  const handleDownloadManifest = (): void => {
    const manifest = latestManifest$.value;
    if (!manifest) return;
    triggerJsonDownload(`${manifest.sessionId}_session-manifest.json`, manifest);
  };

  // 5. Mounted effects: timer & teardown cleanup
  const elapsedTimerEffect$ = sessionStatus$.pipe(
    switchMap((status) => (status === "recording" ? interval(100) : EMPTY)),
    tap(() => elapsedMs$.next(engine.getElapsedMs())),
  );

  const cleanupEffect$ = new Observable<void>(() => {
    return () => {
      for (const entry of surfaces$.value) stopSurfaceTracks(entry);
      for (const item of artifacts$.value) {
        if (item.blobUrl) URL.revokeObjectURL(item.blobUrl);
      }
    };
  });

  // 6. Templates
  const surfaceGrid$ = surfaces$.pipe(
    map((list) =>
      list.length === 0
        ? html`
            <div class="empty-stage">
              <h2>No Display Surfaces Captured Yet</h2>
              <p>
                Configure your <code>getDisplayMedia</code> hints above and click <strong>+ Add Screen / Window / Tab</strong> — repeat to capture multiple
                monitors, windows, and browser tabs in parallel.
              </p>
            </div>
          `
        : html`
            <div class="surfaces-grid">
              ${repeat(
                list,
                (entry) => entry.id,
                (entry) =>
                  SurfaceCard({
                    entry,
                    isRecordingSession$,
                    capabilities,
                    getRegionTargetElement: () => regionTargetEl,
                    onRegisterVideoEl: (id, el) => {
                      if (el) videoElements.set(id, el);
                      else videoElements.delete(id);
                    },
                    onSurfaceEnded: handleSurfaceEnded,
                    onRemove: (id) => void handleRemoveSurface(id),
                  }),
              )}
            </div>
          `,
    ),
  );

  const sideContent$ = sideTab$.pipe(
    map((tab) =>
      tab === "recordings"
        ? RecordingsPanel({
            artifacts$,
            latestManifest$,
            onDownloadArtifact: (artifact) => {
              if (artifact.blobUrl) triggerUrlDownload(artifact.blobUrl, artifact.filename);
            },
            onDeleteArtifact: handleDeleteArtifact,
            onDownloadManifest: handleDownloadManifest,
            onClearAll: handleClearArtifacts,
          })
        : CapabilityProbe({ capabilities }),
    ),
  );

  const template = html`
    <div class="screen-recorder-app">
      <header class="app-header">
        <div class="header-left">
          <a class="back-link" href=${import.meta.env.BASE_URL}>← Prototypes</a>
          <h1>Screen Recorder Prototype</h1>
          <span class="header-pill">${observe(surfaceCountLabel$)}</span>
        </div>
        <div class="header-right">
          <button @click=${() => sideOpen$.next(!sideOpen$.value)}>${observe(sideToggleLabel$)}</button>
        </div>
      </header>

      ${CaptureOptions({
        config$: captureConfig$,
        isCapturing$,
        capabilities,
        onUpdateConfig: (patch) => captureConfig$.next({ ...captureConfig$.value, ...patch }),
        onAddSurface: () => void handleAddSurface(),
      })}
      ${TransportBar({
        sessionStatus$,
        elapsedMs$,
        armedLiveCount$,
        recorderConfig$,
        outputFolderName$,
        capabilities,
        onRecordAll: () => void handleRecordAll(),
        onTogglePause: handleTogglePause,
        onStopAll: () => void handleStopAll(),
        onUpdateRecorderConfig: (patch) => recorderConfig$.next({ ...recorderConfig$.value, ...patch }),
        onPickOutputFolder: () => void handlePickOutputFolder(),
        onClearOutputFolder: () => outputDir$.next(null),
      })}

      <main class=${observe(workspaceClass$)}>
        <section class="stage-pane">
          ${observe(
            bannerMessage$.pipe(
              map((banner) =>
                banner
                  ? html`
                      <div class=${`banner is-${banner.kind}`} role="status">
                        <span>${banner.text}</span>
                        <button @click=${() => bannerMessage$.next(null)}>Dismiss</button>
                      </div>
                    `
                  : nothing,
              ),
            ),
          )}
          ${RegionLab({
            capabilities,
            onTargetElement: (el) => {
              regionTargetEl = el;
            },
          })}
          ${observe(surfaceGrid$)}
        </section>

        ${observe(
          sideOpen$.pipe(
            map((open) =>
              open
                ? html`
                    <aside class="side-pane">
                      <nav class="side-tabs">
                        <button class=${observe(recordingsTabClass$)} @click=${() => sideTab$.next("recordings")}>${observe(recordingsTabLabel$)}</button>
                        <button class=${observe(probeTabClass$)} @click=${() => sideTab$.next("probe")}>API Probe</button>
                      </nav>
                      <div class="side-scroll">${observe(sideContent$)}</div>
                    </aside>
                  `
                : nothing,
            ),
          ),
        )}
      </main>
    </div>
  `;

  return withEffect(template, elapsedTimerEffect$, cleanupEffect$);
});

function triggerUrlDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function triggerJsonDownload(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  triggerUrlDownload(url, filename);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const mountPoint = document.querySelector<HTMLDivElement>("#app");
if (mountPoint) {
  render(ScreenRecorderApp(), mountPoint);
}
