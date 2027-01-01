import { html, nothing, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, Observable, combineLatest, fromEvent, interval, map, of, switchMap, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { AddCameraBar, type AddCameraRequest } from "./add-camera-bar.component";
import { pickDefaultMimeType, probeEnvironment, type EnvironmentProbeResult } from "./api-probe";
import { ApiProbePanel } from "./api-probe-panel.component";
import { CameraCard } from "./camera-card.component";
import {
  applyCameraFormat,
  applyCameraHardwareControl,
  closeCameraSession,
  enumerateVideoDevices,
  openCameraSession,
  patchCameraState,
  refreshCameraSnapshot,
  resetCameraHardwareControls,
  unlockAndEnumerateVideoDevices,
} from "./camera-manager";
import type { CameraSession, DirectoryHandleLike, MasterRecordingStatus, RecordedClip, RecordingSettings, VideoDeviceOption } from "./camera-types";
import { createParallelRecordingController, pickOutputDirectory } from "./recording-engine";
import { RecordingsPanel } from "./recordings-panel.component";
import type { SessionManifest } from "./session-manifest";
import { TransportBar } from "./transport-bar.component";
import "./style.css";
import "./app.component.css";

type SideTab = "recordings" | "probe";

const AppComponent = component(() => {
  const controller = createParallelRecordingController();
  let nextCameraIndex = 1;

  // 1. High-level state
  const probe$ = new BehaviorSubject<EnvironmentProbeResult | null>(null);
  const devices$ = new BehaviorSubject<readonly VideoDeviceOption[]>([]);
  const sessions$ = new BehaviorSubject<readonly CameraSession[]>([]);
  const clips$ = new BehaviorSubject<readonly RecordedClip[]>([]);
  const lastManifest$ = new BehaviorSubject<SessionManifest | null>(null);
  const lastManifestSavedToFolder$ = new BehaviorSubject<boolean>(false);
  const folderHandle$ = new BehaviorSubject<DirectoryHandleLike | null>(null);
  const recordingStatus$ = new BehaviorSubject<MasterRecordingStatus>("idle");
  const elapsedMs$ = new BehaviorSubject<number>(0);
  const isBusy$ = new BehaviorSubject<boolean>(false);
  const globalError$ = new BehaviorSubject<string | null>(null);
  const sideTab$ = new BehaviorSubject<SideTab>("recordings");
  const sideOpen$ = new BehaviorSubject<boolean>(true);
  const recordingSettings$ = new BehaviorSubject<RecordingSettings>({
    mimeType: "",
    videoBitsPerSecond: 8_000_000,
    timesliceMs: 1000,
  });

  // 2. Derived stable streams
  const supportedCodecs$ = probe$.pipe(map((p) => p?.supportedCodecs ?? []));
  const supportsFolderPicker$ = probe$.pipe(map((p) => p?.supportsShowDirectoryPicker ?? false));
  const folderName$ = folderHandle$.pipe(map((h) => h?.name ?? null));
  const openDeviceIds$ = sessions$.pipe(map((list) => new Set(list.map((s) => s.deviceId).filter(Boolean))));
  const totalCameras$ = sessions$.pipe(map((list) => list.length));
  const clipCount$ = clips$.pipe(map((list) => list.length));
  const hasManifest$ = lastManifest$.pipe(map((m) => m !== null));

  const armedCount$ = sessions$.pipe(
    switchMap((list) =>
      list.length === 0 ? of(0) : combineLatest(list.map((s) => s.state$)).pipe(map((states) => states.filter((st) => st.armed && !st.trackEnded).length)),
    ),
  );
  const recordingsTabClass$ = combineLatest([sideOpen$, sideTab$]).pipe(map(([open, tab]) => (open && tab === "recordings" ? "is-active" : "")));
  const probeTabClass$ = combineLatest([sideOpen$, sideTab$]).pipe(map(([open, tab]) => (open && tab === "probe" ? "is-active" : "")));

  // 3. Domain actions
  const runProbe = async (): Promise<void> => {
    const result = await probeEnvironment();
    probe$.next(result);
    if (!recordingSettings$.value.mimeType) {
      const defaultMime = pickDefaultMimeType(result.codecs);
      if (defaultMime) {
        recordingSettings$.next({ ...recordingSettings$.value, mimeType: defaultMime });
      }
    }
  };

  const refreshDevices = async (): Promise<void> => {
    try {
      const list = await enumerateVideoDevices();
      devices$.next(list);
    } catch (err) {
      globalError$.next(formatError(err, "Failed to enumerate video devices"));
    }
  };

  const handleUnlockRefresh = async (requestPtz: boolean): Promise<void> => {
    isBusy$.next(true);
    globalError$.next(null);
    try {
      const list = await unlockAndEnumerateVideoDevices(requestPtz);
      devices$.next(list);
      await runProbe();
    } catch (err) {
      globalError$.next(formatError(err, "Camera permission request failed"));
    } finally {
      isBusy$.next(false);
    }
  };

  const handleAddCamera = async (req: AddCameraRequest): Promise<void> => {
    isBusy$.next(true);
    globalError$.next(null);
    try {
      const matchingDevice = devices$.value.find((d) => d.deviceId === req.deviceId);
      const session = await openCameraSession({
        index: nextCameraIndex++,
        deviceId: req.deviceId || undefined,
        fallbackLabel: matchingDevice?.label,
        resolutionPreset: req.resolutionPreset,
        fpsPreset: req.fpsPreset,
        requestPtz: req.requestPtz,
        includeAudio: req.includeAudio,
      });
      sessions$.next([...sessions$.value, session]);
      await refreshDevices();
      if (req.requestPtz) {
        await runProbe();
      }
    } catch (err) {
      globalError$.next(formatError(err, "Could not open camera"));
    } finally {
      isBusy$.next(false);
    }
  };

  const handleCloseCamera = (sessionId: string): void => {
    const target = sessions$.value.find((s) => s.id === sessionId);
    if (!target) return;
    closeCameraSession(target);
    sessions$.next(sessions$.value.filter((s) => s.id !== sessionId));
  };

  const handlePickFolder = async (): Promise<void> => {
    globalError$.next(null);
    try {
      const handle = await pickOutputDirectory();
      folderHandle$.next(handle);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      globalError$.next(formatError(err, "Could not pick output folder"));
    }
  };

  const handleStartRecording = async (): Promise<void> => {
    globalError$.next(null);
    const armedSessions = sessions$.value.filter((s) => s.state$.value.armed && !s.state$.value.trackEnded);
    const result = await controller.start(armedSessions, recordingSettings$.value, folderHandle$.value);

    if (result.errors.length > 0) {
      globalError$.next(result.errors.join(" | "));
    }
    if (result.startedCount > 0) {
      elapsedMs$.next(0);
      recordingStatus$.next("recording");
    }
  };

  const handlePauseRecording = (): void => {
    controller.pause();
    elapsedMs$.next(controller.getElapsedMs());
    recordingStatus$.next("paused");
  };

  const handleResumeRecording = (): void => {
    controller.resume();
    recordingStatus$.next("recording");
  };

  const handleStopRecording = async (): Promise<void> => {
    recordingStatus$.next("stopping");
    const summary = await controller.stop();
    recordingStatus$.next("idle");

    if (!summary) return;

    if (summary.errors.length > 0) {
      globalError$.next(summary.errors.join(" | "));
    }
    if (summary.clips.length > 0) {
      clips$.next([...summary.clips, ...clips$.value]);
      sideTab$.next("recordings");
      sideOpen$.next(true);
    }
    lastManifest$.next(summary.manifest);
    lastManifestSavedToFolder$.next(summary.manifestSavedToFolder);
  };

  const handleDeleteClip = (clipId: string): void => {
    const target = clips$.value.find((c) => c.id === clipId);
    if (target?.objectUrl) {
      URL.revokeObjectURL(target.objectUrl);
    }
    clips$.next(clips$.value.filter((c) => c.id !== clipId));
  };

  const handleClearClips = (): void => {
    for (const clip of clips$.value) {
      if (clip.objectUrl) URL.revokeObjectURL(clip.objectUrl);
    }
    clips$.next([]);
    lastManifest$.next(null);
    lastManifestSavedToFolder$.next(false);
  };

  const handleDownloadClip = (clip: RecordedClip): void => {
    if (clip.objectUrl) {
      triggerDownload(clip.objectUrl, clip.filename);
      return;
    }
    if (clip.blob) {
      const url = URL.createObjectURL(clip.blob);
      triggerDownload(url, clip.filename);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const handleDownloadManifest = (): void => {
    const manifest = lastManifest$.value;
    if (!manifest) return;
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, "session-manifest.json");
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // 4. Mounted effects
  const bootstrapEffect$ = new Observable<void>(() => {
    void runProbe();
    void refreshDevices();
    return () => {
      for (const session of sessions$.value) {
        closeCameraSession(session);
      }
      for (const clip of clips$.value) {
        if (clip.objectUrl) URL.revokeObjectURL(clip.objectUrl);
      }
    };
  });

  const deviceChangeEffect$ =
    typeof navigator !== "undefined" && navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === "function"
      ? fromEvent(navigator.mediaDevices, "devicechange").pipe(tap(() => void refreshDevices()))
      : EMPTY;

  const timerEffect$ = recordingStatus$.pipe(
    switchMap((status) => (status === "recording" ? interval(100) : EMPTY)),
    tap(() => elapsedMs$.next(controller.getElapsedMs())),
  );

  // 5. Template bindings
  const camerasGrid$ = sessions$.pipe(
    map((sessions) => {
      if (sessions.length === 0) {
        return html`
          <div class="empty-cameras">
            <h2>Multi-Camera Video Recorder</h2>
            <p>
              Open 2 or more webcams simultaneously with independent preview transforms, full hardware controls (focus, exposure, white balance, PTZ), and
              parallel recording.
            </p>
            <ol>
              <li>Click <strong>Unlock &amp; Refresh Cameras</strong> (check <code>Request PTZ</code> if testing pan/tilt/zoom).</li>
              <li>Pick a camera, resolution, and FPS, then click <strong>+ Open Camera</strong>.</li>
              <li>Repeat to add additional cameras in parallel, then press <strong>Record Armed</strong>.</li>
            </ol>
          </div>
        `;
      }

      return html`
        <div class="cameras-grid">
          ${repeat(
            sessions,
            (session) => session.id,
            (session) =>
              CameraCard({
                session,
                onClose: () => handleCloseCamera(session.id),
                onToggleArmed: (armed) => patchCameraState(session.state$, { armed }),
                onUpdateTransform: (transform) => patchCameraState(session.state$, { transform }),
                onSetTransformMode: (transformMode) => patchCameraState(session.state$, { transformMode }),
                onApplyFormat: (res, fps) => void applyCameraFormat(session, res, fps),
                onApplyControl: (key, value) => void applyCameraHardwareControl(session, key, value),
                onResetControls: () => void resetCameraHardwareControls(session),
                onRefreshSnapshot: () => refreshCameraSnapshot(session),
                onDismissControlError: () => patchCameraState(session.state$, { controlError: null }),
              }),
          )}
        </div>
      `;
    }),
  );

  const errorBanner$ = globalError$.pipe(
    map((err) =>
      err
        ? html`
            <div class="global-error" role="alert">
              <span>${err}</span>
              <button type="button" @click=${() => globalError$.next(null)}>Dismiss</button>
            </div>
          `
        : nothing,
    ),
  );

  const sidePanelView$ = sideTab$.pipe(
    map((tab) =>
      tab === "recordings"
        ? RecordingsPanel({
            clips$,
            hasManifest$,
            lastManifestSavedToFolder$,
            onDownloadClip: handleDownloadClip,
            onDeleteClip: handleDeleteClip,
            onClearAll: handleClearClips,
            onDownloadManifest: handleDownloadManifest,
          })
        : ApiProbePanel({
            probe$,
            onReprobe: () => void runProbe(),
          }),
    ),
  );

  const workspaceClass$ = sideOpen$.pipe(map((open) => (open ? "workspace" : "workspace is-side-collapsed")));

  const template = html`
    <div class="app-shell">
      <header class="app-header">
        <div class="header-left">
          <a class="back-link" href=${import.meta.env.BASE_URL}>← Prototypes</a>
          <h1>Video Recorder Prototype</h1>
        </div>
        <div class="header-right">
          <button
            type="button"
            class=${observe(recordingsTabClass$)}
            @click=${() => {
              if (sideOpen$.value && sideTab$.value === "recordings") sideOpen$.next(false);
              else {
                sideTab$.next("recordings");
                sideOpen$.next(true);
              }
            }}
          >
            Recordings (${observe(clipCount$)})
          </button>
          <button
            type="button"
            class=${observe(probeTabClass$)}
            @click=${() => {
              if (sideOpen$.value && sideTab$.value === "probe") sideOpen$.next(false);
              else {
                sideTab$.next("probe");
                sideOpen$.next(true);
              }
            }}
          >
            API Probe
          </button>
        </div>
      </header>

      ${TransportBar({
        recordingStatus$,
        elapsedMs$,
        armedCount$,
        totalCameras$,
        settings$: recordingSettings$,
        supportedCodecs$,
        folderName$,
        supportsFolderPicker$,
        onStart: () => void handleStartRecording(),
        onPause: handlePauseRecording,
        onResume: handleResumeRecording,
        onStop: () => void handleStopRecording(),
        onChangeMimeType: (mimeType) => recordingSettings$.next({ ...recordingSettings$.value, mimeType }),
        onChangeBitrate: (videoBitsPerSecond) => recordingSettings$.next({ ...recordingSettings$.value, videoBitsPerSecond }),
        onChangeTimeslice: (timesliceMs) => recordingSettings$.next({ ...recordingSettings$.value, timesliceMs }),
        onPickFolder: () => void handlePickFolder(),
        onClearFolder: () => folderHandle$.next(null),
      })}
      ${AddCameraBar({
        devices$,
        openDeviceIds$,
        isBusy$,
        onUnlockRefresh: (ptz) => void handleUnlockRefresh(ptz),
        onAddCamera: (req) => void handleAddCamera(req),
      })}
      ${observe(errorBanner$)}

      <div class=${observe(workspaceClass$)}>
        <main class="cameras-pane">${observe(camerasGrid$)}</main>

        <aside class="side-pane" ?hidden=${observe(sideOpen$.pipe(map((o) => !o)))}>
          <nav class="side-tabs" aria-label="Side panel tabs">
            <button
              type="button"
              class=${observe(sideTab$.pipe(map((t) => (t === "recordings" ? "is-active" : ""))))}
              @click=${() => sideTab$.next("recordings")}
            >
              Recordings (${observe(clipCount$)})
            </button>
            <button type="button" class=${observe(sideTab$.pipe(map((t) => (t === "probe" ? "is-active" : ""))))} @click=${() => sideTab$.next("probe")}>
              API Probe
            </button>
          </nav>
          <div class="side-scroll">${observe(sidePanelView$)}</div>
        </aside>
      </div>
    </div>
  `;

  return withEffect(template, bootstrapEffect$, deviceChangeEffect$, timerEffect$);
});

function triggerDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function formatError(err: unknown, prefix: string): string {
  if (err instanceof Error) {
    return `${prefix}: ${err.name}${err.message ? ` — ${err.message}` : ""}`;
  }
  return `${prefix}: ${String(err)}`;
}

const mountPoint = document.querySelector<HTMLDivElement>("#app");
if (mountPoint) {
  render(AppComponent(), mountPoint);
}
