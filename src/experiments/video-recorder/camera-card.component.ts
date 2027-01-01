import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, Observable, combineLatest, distinctUntilChanged, interval, map, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import type { HardwareControlKey, HardwareControlValue } from "./camera-controls";
import { readTrackSettings } from "./camera-manager";
import {
  FPS_PRESETS,
  RESOLUTION_PRESETS,
  type CameraSession,
  type FpsPreset,
  type ResolutionPresetId,
  type TransformRecordMode,
  type VideoTransform,
} from "./camera-types";
import { HardwareControls } from "./hardware-controls.component";
import { formatBytes } from "./session-manifest";
import {
  DEFAULT_TRANSFORM,
  buildCssTransform,
  buildFfmpegFilter,
  computePreviewScale,
  formatTransformSummary,
  isIdentityTransform,
  rotateTransform,
  toggleFlipH,
  toggleFlipV,
} from "./transform-math";
import "./camera-card.component.css";

export interface CameraCardProps {
  readonly session: CameraSession;
  readonly onClose: () => void;
  readonly onToggleArmed: (armed: boolean) => void;
  readonly onUpdateTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onApplyFormat: (resolutionPreset: ResolutionPresetId, fpsPreset: FpsPreset) => void;
  readonly onApplyControl: (key: HardwareControlKey, value: HardwareControlValue) => void;
  readonly onResetControls: () => void;
  readonly onRefreshSnapshot: () => void;
  readonly onDismissControlError: () => void;
}

export const CameraCard = component((props: CameraCardProps) => {
  const videoRef = createRef<HTMLVideoElement>();
  const stageRef = createRef<HTMLDivElement>();

  const stageSize$ = new BehaviorSubject<{ readonly width: number; readonly height: number }>({ width: 0, height: 0 });
  const draftResolution$ = new BehaviorSubject<ResolutionPresetId>(props.session.state$.value.resolutionPreset);
  const draftFps$ = new BehaviorSubject<FpsPreset>(props.session.state$.value.fpsPreset);

  // Measure the video stage container so 90°/270° rotated previews scale cleanly without clipping
  const stageResizeEffect$ = new Observable<void>(() => {
    let observer: ResizeObserver | null = null;
    const attach = () => {
      const stageEl = stageRef.value;
      if (!stageEl) return;
      const update = () => {
        const rect = stageEl.getBoundingClientRect();
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        if (w !== stageSize$.value.width || h !== stageSize$.value.height) {
          stageSize$.next({ width: w, height: h });
        }
      };
      update();
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(update);
        observer.observe(stageEl);
      }
    };
    const rafId = requestAnimationFrame(attach);
    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  });

  // Poll live playback quality & track settings at 500ms without remounting the <video>
  const telemetryEffect$ = interval(500).pipe(
    tap(() => {
      if (props.session.state$.closed) return;
      const videoEl = videoRef.value;
      const settings = readTrackSettings(props.session.videoTrack);
      const quality = videoEl && typeof videoEl.getVideoPlaybackQuality === "function" ? videoEl.getVideoPlaybackQuality() : null;

      const width = videoEl?.videoWidth || settings.width || props.session.state$.value.telemetry.width;
      const height = videoEl?.videoHeight || settings.height || props.session.state$.value.telemetry.height;
      const frameRate = settings.frameRate ?? props.session.state$.value.telemetry.frameRate;
      const totalVideoFrames = quality ? quality.totalVideoFrames : props.session.state$.value.telemetry.totalVideoFrames;
      const droppedVideoFrames = quality ? quality.droppedVideoFrames : props.session.state$.value.telemetry.droppedVideoFrames;

      const prev = props.session.state$.value;
      const t = prev.telemetry;
      if (
        t.width !== width ||
        t.height !== height ||
        t.frameRate !== frameRate ||
        t.totalVideoFrames !== totalVideoFrames ||
        t.droppedVideoFrames !== droppedVideoFrames
      ) {
        props.session.state$.next({
          ...prev,
          telemetry: {
            ...t,
            width,
            height,
            frameRate,
            totalVideoFrames,
            droppedVideoFrames,
          },
        });
      }
    }),
  );

  const label$ = props.session.state$.pipe(
    map((s) => s.label),
    distinctUntilChanged(),
  );
  const armed$ = props.session.state$.pipe(
    map((s) => s.armed),
    distinctUntilChanged(),
  );
  const recordingStatus$ = props.session.state$.pipe(
    map((s) => s.recordingStatus),
    distinctUntilChanged(),
  );
  const isRecording$ = recordingStatus$.pipe(map((status) => status !== "idle"));
  const trackEnded$ = props.session.state$.pipe(
    map((s) => s.trackEnded),
    distinctUntilChanged(),
  );
  const transform$ = props.session.state$.pipe(
    map((s) => s.transform),
    distinctUntilChanged(),
  );
  const transformMode$ = props.session.state$.pipe(
    map((s) => s.transformMode),
    distinctUntilChanged(),
  );
  const telemetry$ = props.session.state$.pipe(
    map((s) => s.telemetry),
    distinctUntilChanged(),
  );
  const formatError$ = props.session.state$.pipe(
    map((s) => s.formatError),
    distinctUntilChanged(),
  );

  const videoStyle$ = combineLatest([transform$, telemetry$, stageSize$]).pipe(
    map(([transform, telemetry, stageSize]) => {
      const scale = computePreviewScale(telemetry.width, telemetry.height, stageSize.width, stageSize.height, transform.rotationDeg);
      return `transform: ${buildCssTransform(transform, scale)}`;
    }),
    distinctUntilChanged(),
  );

  const cardClass$ = combineLatest([recordingStatus$, armed$, trackEnded$]).pipe(
    map(([status, armed, ended]) => {
      const classes = ["camera-card"];
      if (status === "recording") classes.push("is-recording");
      else if (status === "paused") classes.push("is-paused");
      if (!armed) classes.push("is-disarmed");
      if (ended) classes.push("is-ended");
      return classes.join(" ");
    }),
    distinctUntilChanged(),
  );

  const statusPill$ = combineLatest([recordingStatus$, trackEnded$]).pipe(
    map(([status, ended]) => {
      if (ended) return html`<span class="badge is-danger">ENDED</span>`;
      if (status === "recording") return html`<span class="badge is-danger">REC</span>`;
      if (status === "paused") return html`<span class="badge is-warn">PAUSED</span>`;
      if (status === "stopping") return html`<span class="badge is-warn">STOPPING</span>`;
      return html`<span class="badge is-ok">LIVE</span>`;
    }),
  );

  const telemetryLine$ = telemetry$.pipe(
    map((t) => {
      const dims = t.width > 0 && t.height > 0 ? `${t.width}×${t.height}` : "—";
      const fps = t.frameRate > 0 ? `${t.frameRate.toFixed(1)} fps` : "— fps";
      return html`
        <span>${dims} @ ${fps}</span>
        <span>Recorded: <strong>${formatBytes(t.recordedBytes)}</strong></span>
        <span>Dropped: <strong>${t.droppedVideoFrames}</strong> / ${t.totalVideoFrames}</span>
      `;
    }),
  );

  const transformHint$ = combineLatest([transform$, transformMode$]).pipe(
    map(([transform, mode]) => {
      const filter = buildFfmpegFilter(transform);
      if (mode === "baked") {
        return html`<span class="hint-chip is-baked">Canvas baked (${formatTransformSummary(transform)})</span>`;
      }
      if (!filter) {
        return html`<span class="hint-chip">Raw native stream (no transform)</span>`;
      }
      return html`<span class="hint-chip" title="Apply in post-processing with ffmpeg">Raw + metadata · <code>-vf ${filter}</code></span>`;
    }),
  );

  const stageOverlayBadge$ = combineLatest([transform$, transformMode$]).pipe(
    map(([transform, mode]) => {
      const summary = formatTransformSummary(transform);
      const modeTag = mode === "baked" ? "BAKED" : "RAW";
      return isIdentityTransform(transform) ? modeTag : `${modeTag} · ${summary}`;
    }),
  );

  const flipHActive$ = transform$.pipe(map((t) => (t.flipH ? "is-active" : "")));
  const flipVActive$ = transform$.pipe(map((t) => (t.flipV ? "is-active" : "")));
  const resetDisabled$ = transform$.pipe(map((t) => isIdentityTransform(t)));

  const updateTransform = (updater: (current: VideoTransform) => VideoTransform) => {
    props.onUpdateTransform(updater(props.session.state$.value.transform));
  };

  const initialFlags = props.session.state$.value;

  const template = html`
    <article class=${observe(cardClass$)}>
      <header class="card-header">
        <div class="title-group">
          <span class="cam-index">CAM ${props.session.index}</span>
          <h3 class="cam-label" title=${observe(label$)}>${observe(label$)}</h3>
          ${observe(statusPill$)} ${initialFlags.requestPtz ? html`<span class="badge is-accent">PTZ</span>` : nothing}
          ${initialFlags.hasAudio ? html`<span class="badge">AUDIO</span>` : html`<span class="badge is-muted">VIDEO ONLY</span>`}
        </div>

        <div class="header-actions">
          <label class="arm-toggle" title="Include this camera in Master Record All Armed">
            <input
              type="checkbox"
              .checked=${observe(armed$)}
              ?disabled=${observe(isRecording$)}
              @change=${(e: Event) => props.onToggleArmed((e.target as HTMLInputElement).checked)}
            />
            <span>${observe(armed$.pipe(map((a) => (a ? "Armed" : "Disarmed"))))}</span>
          </label>
          <button type="button" class="close-btn" ?disabled=${observe(isRecording$)} @click=${props.onClose} title="Stop tracks and remove camera">×</button>
        </div>
      </header>

      <div class="video-stage" ${ref(stageRef)}>
        <video class="preview-video" autoplay muted playsinline .srcObject=${props.session.stream} style=${observe(videoStyle$)} ${ref(videoRef)}></video>
        <div class="stage-overlay">${observe(stageOverlayBadge$)}</div>
      </div>

      <div class="telemetry-bar">${observe(telemetryLine$)}</div>

      <div class="transform-bar">
        <div class="transform-buttons">
          <button type="button" class=${observe(flipHActive$)} @click=${() => updateTransform(toggleFlipH)} title="Flip preview horizontally">Flip H</button>
          <button type="button" class=${observe(flipVActive$)} @click=${() => updateTransform(toggleFlipV)} title="Flip preview vertically">Flip V</button>
          <button type="button" @click=${() => updateTransform((t) => rotateTransform(t, -90))} title="Rotate counter-clockwise 90°">↺ -90°</button>
          <button type="button" @click=${() => updateTransform((t) => rotateTransform(t, 90))} title="Rotate clockwise 90°">↻ +90°</button>
          <button type="button" ?disabled=${observe(resetDisabled$)} @click=${() => props.onUpdateTransform(DEFAULT_TRANSFORM)}>Reset</button>
        </div>

        <label class="mode-field" title="Raw records unmodified sensor stream + metadata; Baked composites flip/rotation via Canvas">
          <span>Record:</span>
          <select
            .value=${observe(transformMode$)}
            ?disabled=${observe(isRecording$)}
            @change=${(e: Event) => props.onSetTransformMode((e.target as HTMLSelectElement).value as TransformRecordMode)}
          >
            <option value="raw">Raw (metadata)</option>
            <option value="baked">Baked (canvas)</option>
          </select>
        </label>
      </div>

      <div class="transform-hint-row">${observe(transformHint$)}</div>

      <div class="format-bar">
        <span class="format-label">Live Format:</span>
        <select
          .value=${observe(draftResolution$)}
          ?disabled=${observe(isRecording$)}
          @change=${(e: Event) => draftResolution$.next((e.target as HTMLSelectElement).value as ResolutionPresetId)}
        >
          ${RESOLUTION_PRESETS.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
        </select>

        <select
          .value=${observe(draftFps$.pipe(map(String)))}
          ?disabled=${observe(isRecording$)}
          @change=${(e: Event) => {
            const raw = (e.target as HTMLSelectElement).value;
            draftFps$.next(raw === "auto" ? "auto" : (Number(raw) as FpsPreset));
          }}
        >
          ${FPS_PRESETS.map((p) => html`<option value=${String(p.value)}>${p.label}</option>`)}
        </select>

        <button type="button" ?disabled=${observe(isRecording$)} @click=${() => props.onApplyFormat(draftResolution$.value, draftFps$.value)}>Apply</button>

        ${observe(formatError$.pipe(map((err) => (err ? html`<span class="format-error" title=${err}>${err}</span>` : nothing))))}
      </div>

      <details class="hw-section" open>
        <summary>Hardware Controls (Focus · Exposure · White Balance · Optics/PTZ)</summary>
        <div class="hw-body">
          ${HardwareControls({
            session: props.session,
            onApplyControl: props.onApplyControl,
            onResetControls: props.onResetControls,
            onRefreshSnapshot: props.onRefreshSnapshot,
            onDismissError: props.onDismissControlError,
          })}
        </div>
      </details>
    </article>
  `;

  return withEffect(template, stageResizeEffect$, telemetryEffect$);
});
