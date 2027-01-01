import { html, nothing, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import {
  BehaviorSubject,
  combineLatest,
  concat,
  defer,
  finalize,
  from,
  fromEvent,
  map,
  Observable,
  Subject,
  switchMap,
  take,
  takeUntil,
  tap,
  timer,
} from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { ApiProbeComponent } from "./api-probe.component";
import { RESOLUTION_PRESETS } from "./camera-capabilities";
import { CameraCardComponent } from "./camera-card.component";
import {
  applyResolutionPresetToSession,
  closeCameraSession,
  enumerateVideoInputs,
  openCameraSession,
  refreshSessionHardwareState,
  resetSessionControlsToAuto,
  unlockAndRefreshCameras,
} from "./camera-manager";
import { probeCameraEnvironment } from "./capability-probe";
import { capturePhotoFromSession, downloadBlob, downloadGalleryManifest, saveGalleryToDirectory } from "./capture-pipeline";
import { buildBurstSchedule } from "./capture-utils";
import { GalleryComponent } from "./gallery.component";
import { PhotoLightboxComponent } from "./photo-lightbox.component";
import type {
  BurstCount,
  BurstIntervalMs,
  CameraDeviceInfo,
  CameraSession,
  CapabilityProbeReport,
  CaptureConfig,
  CaptureEngineMode,
  CapturedPhoto,
  CaptureSequenceStatus,
  OutputImageFormat,
  ResolutionPresetId,
  TimerSeconds,
} from "./types";
import "./style.css";
import "./app.component.css";

const DEFAULT_CAPTURE_CONFIG: CaptureConfig = {
  engine: "auto",
  format: "image/jpeg",
  quality: 0.92,
  timerSeconds: 0,
  burstCount: 1,
  burstIntervalMs: 250,
  applyTransformToSaved: true,
  showRuleOfThirds: false,
};

const IDLE_SEQUENCE_STATUS: CaptureSequenceStatus = {
  active: false,
  phase: "idle",
  targetCameraIds: [],
  countdownRemaining: 0,
  burstShotCurrent: 0,
  burstShotTotal: 0,
};

const ENGINE_OPTIONS: readonly { readonly value: CaptureEngineMode; readonly label: string }[] = [
  { value: "auto", label: "Auto (takePhoto → grabFrame → canvas)" },
  { value: "takePhoto", label: "ImageCapture.takePhoto()" },
  { value: "grabFrame", label: "ImageCapture.grabFrame()" },
  { value: "canvas", label: "Canvas (<video> frame)" },
];

const FORMAT_OPTIONS: readonly { readonly value: OutputImageFormat; readonly label: string }[] = [
  { value: "image/png", label: "PNG (Lossless)" },
  { value: "image/jpeg", label: "JPEG" },
  { value: "image/webp", label: "WebP" },
];

const TIMER_OPTIONS: readonly TimerSeconds[] = [0, 3, 5, 10];
const BURST_OPTIONS: readonly BurstCount[] = [1, 3, 5];
const BURST_INTERVAL_OPTIONS: readonly BurstIntervalMs[] = [150, 250, 500, 1000];

const AppComponent = component(() => {
  // 1. Hoisted application state
  const probeReport$ = new BehaviorSubject<CapabilityProbeReport>(probeCameraEnvironment());
  const devices$ = new BehaviorSubject<readonly CameraDeviceInfo[]>([]);
  const sessions$ = new BehaviorSubject<readonly CameraSession[]>([]);
  const photos$ = new BehaviorSubject<readonly CapturedPhoto[]>([]);
  const selectedPhotoId$ = new BehaviorSubject<string | null>(null);
  const captureConfig$ = new BehaviorSubject<CaptureConfig>(DEFAULT_CAPTURE_CONFIG);
  const sequenceStatus$ = new BehaviorSubject<CaptureSequenceStatus>(IDLE_SEQUENCE_STATUS);
  const defaultPresetId$ = new BehaviorSubject<ResolutionPresetId>("max");
  const requestPtz$ = new BehaviorSubject<boolean>(false);
  const statusNotice$ = new BehaviorSubject<string | null>(null);
  const exportStatus$ = new BehaviorSubject<string | null>(null);
  const isUnlocking$ = new BehaviorSubject<boolean>(false);

  // 2. Derived observables (created once so child component props stay stable)
  const showGrid$ = captureConfig$.pipe(map((c) => c.showRuleOfThirds));
  const openCount$ = sessions$.pipe(map((s) => s.length));
  const isLossless$ = captureConfig$.pipe(map((c) => c.format === "image/png"));
  const isSingleShot$ = captureConfig$.pipe(map((c) => c.burstCount === 1));
  const canSnapAll$ = combineLatest([sessions$, sequenceStatus$]).pipe(map(([sessions, seq]) => sessions.some((s) => !s.state$.value.isEnded) && !seq.active));

  // 3. Action subjects
  const refreshDevices$ = new Subject<void>();
  const startSequence$ = new Subject<readonly string[]>();
  const cancelSequence$ = new Subject<void>();

  // 4. Helper mutations
  const patchConfig = (patch: Partial<CaptureConfig>) => {
    captureConfig$.next({ ...captureConfig$.value, ...patch });
  };

  const addCapturedPhotos = (captured: readonly CapturedPhoto[]) => {
    if (captured.length === 0) return;
    photos$.next([...captured, ...photos$.value]);
  };

  const handleUnlockAndRefresh = async () => {
    isUnlocking$.next(true);
    statusNotice$.next(null);
    try {
      const { devices, warning } = await unlockAndRefreshCameras(requestPtz$.value);
      devices$.next(devices);
      statusNotice$.next(warning ?? `Detected ${devices.length} camera${devices.length === 1 ? "" : "s"}.`);
    } catch (err) {
      statusNotice$.next(`Camera unlock failed: ${toErrorMessage(err)}`);
    } finally {
      isUnlocking$.next(false);
    }
  };

  const handleOpenCamera = async (deviceId: string | null, fallbackLabel: string) => {
    statusNotice$.next(null);
    try {
      const { session, warning } = await openCameraSession({
        deviceId,
        fallbackLabel,
        presetId: defaultPresetId$.value,
        requestPtz: requestPtz$.value,
      });
      sessions$.next([...sessions$.value, session]);
      if (warning) statusNotice$.next(warning);
      // Re-enumerate in case opening the first camera unlocked device labels
      refreshDevices$.next();
    } catch (err) {
      statusNotice$.next(`Failed to open camera "${fallbackLabel}": ${toErrorMessage(err)}`);
    }
  };

  const handleCloseCamera = (sessionId: string) => {
    const target = sessions$.value.find((s) => s.id === sessionId);
    if (!target) return;
    closeCameraSession(target);
    sessions$.next(sessions$.value.filter((s) => s.id !== sessionId));
  };

  const handleDeletePhoto = (photoId: string) => {
    const target = photos$.value.find((p) => p.id === photoId);
    if (target) {
      URL.revokeObjectURL(target.objectUrl);
    }
    photos$.next(photos$.value.filter((p) => p.id !== photoId));
    if (selectedPhotoId$.value === photoId) {
      selectedPhotoId$.next(null);
    }
  };

  const handleClearGallery = () => {
    for (const photo of photos$.value) {
      URL.revokeObjectURL(photo.objectUrl);
    }
    photos$.next([]);
    selectedPhotoId$.next(null);
    exportStatus$.next("Gallery cleared.");
  };

  const handleSaveAllToFolder = async () => {
    const currentPhotos = photos$.value;
    if (currentPhotos.length === 0) return;
    exportStatus$.next("Saving photos and manifest.json…");
    try {
      const { directoryName, writtenCount } = await saveGalleryToDirectory(currentPhotos);
      exportStatus$.next(`Saved ${writtenCount} photo${writtenCount === 1 ? "" : "s"} + manifest.json to "${directoryName}".`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        exportStatus$.next(null);
        return;
      }
      exportStatus$.next(`Save to folder failed: ${toErrorMessage(err)}`);
    }
  };

  const triggerSnapTargets = (cameraIds: readonly string[]) => {
    if (cameraIds.length === 0 || sequenceStatus$.value.active) return;
    startSequence$.next(cameraIds);
  };

  const triggerSnapAll = () => {
    const ids = sessions$.value.filter((s) => !s.state$.value.isEnded).map((s) => s.id);
    triggerSnapTargets(ids);
  };

  // 5. Mounted reactive effects
  const enumerateEffect$ = refreshDevices$.pipe(switchMap(() => from(enumerateVideoInputs()).pipe(tap((devices) => devices$.next(devices)))));

  const initialAndDeviceChangeEffect$ = new Observable<void>((subscriber) => {
    refreshDevices$.next();
    const mediaDevices = navigator.mediaDevices;
    if (mediaDevices && typeof mediaDevices.addEventListener === "function") {
      const sub = fromEvent(mediaDevices, "devicechange").subscribe(() => refreshDevices$.next());
      subscriber.add(sub);
    }
    // Cleanup open streams and object URLs on app unmount
    return () => {
      for (const session of sessions$.value) {
        closeCameraSession(session);
      }
      for (const photo of photos$.value) {
        URL.revokeObjectURL(photo.objectUrl);
      }
    };
  });

  const captureSequenceEffect$ = startSequence$.pipe(
    switchMap((targetIds) => {
      const config = captureConfig$.value;
      const countdownSteps: Observable<unknown>[] = [];

      if (config.timerSeconds > 0) {
        countdownSteps.push(
          timer(0, 1000).pipe(
            take(config.timerSeconds),
            tap((elapsed) => {
              sequenceStatus$.next({
                active: true,
                phase: "countdown",
                targetCameraIds: targetIds,
                countdownRemaining: config.timerSeconds - elapsed,
                burstShotCurrent: 0,
                burstShotTotal: config.burstCount,
              });
            }),
          ),
        );
        // Wait final second tick after displaying "1" before firing shutter
        countdownSteps.push(timer(1000));
      }

      const burstOffsets = buildBurstSchedule(config.burstCount, config.burstIntervalMs);
      const burstSteps: Observable<unknown>[] = burstOffsets.map((_, idx) => {
        const shotNumber = idx + 1;
        const shot$ = defer(async () => {
          sequenceStatus$.next({
            active: true,
            phase: "burst",
            targetCameraIds: targetIds,
            countdownRemaining: 0,
            burstShotCurrent: shotNumber,
            burstShotTotal: config.burstCount,
          });

          const activeTargets = sessions$.value.filter((s) => targetIds.includes(s.id) && !s.state$.value.isEnded);
          if (activeTargets.length === 0) return;

          const latestConfig = captureConfig$.value;
          const burstMeta = config.burstCount > 1 ? { index: shotNumber, total: config.burstCount } : undefined;
          const settled = await Promise.allSettled(activeTargets.map((session) => capturePhotoFromSession(session, latestConfig, burstMeta)));

          const captured: CapturedPhoto[] = [];
          const errors: string[] = [];
          for (const res of settled) {
            if (res.status === "fulfilled") {
              captured.push(res.value);
            } else {
              errors.push(toErrorMessage(res.reason));
            }
          }

          addCapturedPhotos(captured);
          if (errors.length > 0) {
            statusNotice$.next(`Capture warning: ${errors[0]}`);
          }
        });

        return idx < burstOffsets.length - 1 ? concat(shot$, timer(config.burstIntervalMs)) : shot$;
      });

      return concat(...countdownSteps, ...burstSteps).pipe(
        takeUntil(cancelSequence$),
        finalize(() => sequenceStatus$.next(IDLE_SEQUENCE_STATUS)),
      );
    }),
  );

  // Spacebar shortcut to snap all open cameras when not focused in an editable/interactive element
  const keyboardShortcutEffect$ = fromEvent<KeyboardEvent>(window, "keydown").pipe(
    tap((e) => {
      if (e.code !== "Space" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (selectedPhotoId$.value !== null) return;
      if (isInteractiveInputTarget(e.target)) return;
      if (sessions$.value.length === 0) return;
      e.preventDefault();
      if (sequenceStatus$.value.active) {
        cancelSequence$.next();
      } else {
        triggerSnapAll();
      }
    }),
  );

  // 6. Derived UI blocks
  const devicePickerList$ = combineLatest([devices$, sessions$]).pipe(
    map(([devices, openSessions]) => {
      if (devices.length === 0) {
        return html` <button type="button" class="device-chip" @click=${() => handleOpenCamera(null, "Default Camera")}>+ Open Default Camera</button> `;
      }

      return devices.map((device) => {
        const openSession = device.deviceId ? openSessions.find((s) => s.deviceId === device.deviceId) : undefined;
        return openSession
          ? html`
              <button type="button" class="device-chip is-open" title="Click to close this camera" @click=${() => handleCloseCamera(openSession.id)}>
                ● ${device.label} (Close)
              </button>
            `
          : html`
              <button
                type="button"
                class="device-chip"
                title="Click to open this camera alongside any other open cameras"
                @click=${() => handleOpenCamera(device.deviceId || null, device.label)}
              >
                + ${device.label}
              </button>
            `;
      });
    }),
  );

  const sequenceBanner$ = sequenceStatus$.pipe(
    map((seq) => {
      if (!seq.active) return nothing;
      const text = seq.phase === "countdown" ? `Countdown: ${seq.countdownRemaining}s…` : `Burst: ${seq.burstShotCurrent} / ${seq.burstShotTotal}`;
      return html`
        <div class="sequence-bar">
          <span class="sequence-label">${text}</span>
          <button type="button" class="cancel-btn" @click=${() => cancelSequence$.next()}>Cancel</button>
        </div>
      `;
    }),
  );

  const noticeBanner$ = statusNotice$.pipe(
    map((msg) =>
      msg
        ? html`
            <div class="notice-bar">
              <span>${msg}</span>
              <button type="button" @click=${() => statusNotice$.next(null)}>Dismiss</button>
            </div>
          `
        : nothing,
    ),
  );

  const cameraGrid$ = sessions$.pipe(
    map((sessions) => {
      if (sessions.length === 0) {
        return html`
          <div class="empty-stage">
            <h2>No cameras open yet</h2>
            <p>
              Click <strong>Unlock &amp; Refresh Cameras</strong> above to list your video devices, then open one or multiple cameras simultaneously (e.g., face
              webcam + overhead desk camera).
            </p>
            <button type="button" class="primary-btn" @click=${() => handleOpenCamera(null, "Default Camera")}>Open Default Camera</button>
          </div>
        `;
      }

      return html`
        <div class=${sessions.length > 1 ? "camera-grid is-multi" : "camera-grid"}>
          ${repeat(
            sessions,
            (session) => session.id,
            (session) =>
              CameraCardComponent({
                session,
                showGrid$,
                sequence$: sequenceStatus$,
                onSnap: () => triggerSnapTargets([session.id]),
                onCancelSequence: () => cancelSequence$.next(),
                onClose: () => handleCloseCamera(session.id),
                onPresetChange: (presetId) => void applyResolutionPresetToSession(session, presetId),
                onResetAuto: () => void resetSessionControlsToAuto(session),
                onRefreshHardware: () => void refreshSessionHardwareState(session),
              }),
          )}
        </div>
      `;
    }),
  );

  // 7. High-level screen template
  const template = html`
    <div class="app-component">
      <header class="app-header">
        <div class="header-left">
          <a class="back-link" href=${import.meta.env.BASE_URL}>← Home</a>
          <h1>Camera Prototype</h1>
          <span class="header-pill">${observe(openCount$.pipe(map((n) => `${n} open`)))}</span>
        </div>

        <div class="camera-picker-bar">
          <button type="button" ?disabled=${observe(isUnlocking$)} @click=${handleUnlockAndRefresh}>
            ${observe(isUnlocking$.pipe(map((busy) => (busy ? "Unlocking…" : "Unlock & Refresh Cameras"))))}
          </button>

          <label class="inline-toggle" title="Include panTiltZoom: true when requesting camera access">
            <input type="checkbox" .checked=${observe(requestPtz$)} @change=${(e: Event) => requestPtz$.next((e.target as HTMLInputElement).checked)} />
            Request PTZ permission (<code>panTiltZoom: true</code>)
          </label>

          <label class="inline-field">
            <span>New Camera Preset</span>
            <select
              .value=${observe(defaultPresetId$)}
              @change=${(e: Event) => defaultPresetId$.next((e.target as HTMLSelectElement).value as ResolutionPresetId)}
            >
              ${RESOLUTION_PRESETS.map((p) => html`<option value=${p.id} ?selected=${p.id === defaultPresetId$.value}>${p.label}</option>`)}
            </select>
          </label>
        </div>

        <div class="device-chips" aria-label="Available cameras">${observe(devicePickerList$)}</div>
      </header>

      <section class="capture-toolbar" aria-label="Global capture settings">
        <label class="toolbar-field">
          <span>Engine</span>
          <select
            .value=${observe(captureConfig$.pipe(map((c) => c.engine)))}
            @change=${(e: Event) => patchConfig({ engine: (e.target as HTMLSelectElement).value as CaptureEngineMode })}
          >
            ${ENGINE_OPTIONS.map((opt) => html`<option value=${opt.value} ?selected=${opt.value === DEFAULT_CAPTURE_CONFIG.engine}>${opt.label}</option>`)}
          </select>
        </label>

        <label class="toolbar-field">
          <span>Format</span>
          <select
            .value=${observe(captureConfig$.pipe(map((c) => c.format)))}
            @change=${(e: Event) => patchConfig({ format: (e.target as HTMLSelectElement).value as OutputImageFormat })}
          >
            ${FORMAT_OPTIONS.map((opt) => html`<option value=${opt.value} ?selected=${opt.value === DEFAULT_CAPTURE_CONFIG.format}>${opt.label}</option>`)}
          </select>
        </label>

        <label class="toolbar-field">
          <span>Quality</span>
          <input
            type="range"
            min="0.1"
            max="1"
            step="0.05"
            ?disabled=${observe(isLossless$)}
            .value=${observe(captureConfig$.pipe(map((c) => String(c.quality))))}
            @input=${(e: Event) => patchConfig({ quality: Number((e.target as HTMLInputElement).value) })}
          />
          <code class="quality-val"> ${observe(captureConfig$.pipe(map((c) => (c.format === "image/png" ? "Lossless" : c.quality.toFixed(2)))))} </code>
        </label>

        <label class="toolbar-field">
          <span>Timer</span>
          <select
            .value=${observe(captureConfig$.pipe(map((c) => String(c.timerSeconds))))}
            @change=${(e: Event) => patchConfig({ timerSeconds: Number((e.target as HTMLSelectElement).value) as TimerSeconds })}
          >
            ${TIMER_OPTIONS.map(
              (sec) => html`<option value=${String(sec)} ?selected=${sec === DEFAULT_CAPTURE_CONFIG.timerSeconds}>${sec === 0 ? "Off" : `${sec}s`}</option>`,
            )}
          </select>
        </label>

        <label class="toolbar-field">
          <span>Burst</span>
          <select
            .value=${observe(captureConfig$.pipe(map((c) => String(c.burstCount))))}
            @change=${(e: Event) => patchConfig({ burstCount: Number((e.target as HTMLSelectElement).value) as BurstCount })}
          >
            ${BURST_OPTIONS.map(
              (cnt) =>
                html`<option value=${String(cnt)} ?selected=${cnt === DEFAULT_CAPTURE_CONFIG.burstCount}>${cnt === 1 ? "Single (1)" : `${cnt} shots`}</option>`,
            )}
          </select>
        </label>

        <label class="toolbar-field">
          <span>Interval</span>
          <select
            ?disabled=${observe(isSingleShot$)}
            .value=${observe(captureConfig$.pipe(map((c) => String(c.burstIntervalMs))))}
            @change=${(e: Event) => patchConfig({ burstIntervalMs: Number((e.target as HTMLSelectElement).value) as BurstIntervalMs })}
          >
            ${BURST_INTERVAL_OPTIONS.map((ms) => html`<option value=${String(ms)} ?selected=${ms === DEFAULT_CAPTURE_CONFIG.burstIntervalMs}>${ms}ms</option>`)}
          </select>
        </label>

        <label class="inline-toggle">
          <input
            type="checkbox"
            .checked=${observe(captureConfig$.pipe(map((c) => c.showRuleOfThirds)))}
            @change=${(e: Event) => patchConfig({ showRuleOfThirds: (e.target as HTMLInputElement).checked })}
          />
          Rule-of-Thirds grid
        </label>

        <label
          class="inline-toggle"
          title="When enabled, flip/rotate is baked into the saved image file. When disabled, saves raw sensor capture with transform metadata."
        >
          <input
            type="checkbox"
            .checked=${observe(captureConfig$.pipe(map((c) => c.applyTransformToSaved)))}
            @change=${(e: Event) => patchConfig({ applyTransformToSaved: (e.target as HTMLInputElement).checked })}
          />
          Apply transform to saved photo
        </label>

        <div class="toolbar-snap-group">
          ${observe(sequenceBanner$)}
          <button
            type="button"
            class="snap-all-btn"
            ?disabled=${observe(canSnapAll$.pipe(map((ok) => !ok)))}
            title="Shortcut: Spacebar"
            @click=${triggerSnapAll}
          >
            ${observe(openCount$.pipe(map((n) => `Snap All Open Cameras (${n})`)))}
          </button>
        </div>
      </section>

      ${observe(noticeBanner$)}

      <div class="workspace-split">
        <main class="viewfinder-pane">
          ${ApiProbeComponent({
            report$: probeReport$,
            onRefresh: () => probeReport$.next(probeCameraEnvironment()),
          })}
          ${observe(cameraGrid$)}
        </main>

        ${GalleryComponent({
          photos$,
          exportStatus$,
          onInspect: (id) => selectedPhotoId$.next(id),
          onDownload: (photo) => downloadBlob(photo.blob, photo.filename),
          onDelete: handleDeletePhoto,
          onSaveAllToFolder: () => void handleSaveAllToFolder(),
          onDownloadManifest: () => downloadGalleryManifest(photos$.value),
          onClearAll: handleClearGallery,
        })}
      </div>

      ${PhotoLightboxComponent({
        photos$,
        selectedId$: selectedPhotoId$,
        onClose: () => selectedPhotoId$.next(null),
        onSelectId: (id) => selectedPhotoId$.next(id),
        onDownload: (photo) => downloadBlob(photo.blob, photo.filename),
        onDelete: handleDeletePhoto,
      })}
    </div>
  `;

  return withEffect(template, enumerateEffect$, initialAndDeviceChangeEffect$, captureSequenceEffect$, keyboardShortcutEffect$);
});

function isInteractiveInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A") {
    return true;
  }
  return target.isContentEditable;
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
