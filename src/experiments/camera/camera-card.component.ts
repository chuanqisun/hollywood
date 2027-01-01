import { html, nothing } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, combineLatest, distinctUntilChanged, EMPTY, fromEvent, map, merge, Observable, switchMap, tap, timer } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { formatMaxPhotoResolution, RESOLUTION_PRESETS } from "./camera-capabilities";
import { CameraControlsComponent } from "./camera-controls.component";
import {
  buildCssTransform,
  computePreviewFitScale,
  formatTransformSummary,
  isIdentityTransform,
  resetTransform,
  rotateTransform,
  toggleFlipH,
  toggleFlipV,
} from "./transform";
import type { CameraSession, CaptureSequenceStatus, ResolutionPresetId } from "./types";
import "./camera-card.component.css";

export interface CameraCardProps {
  readonly session: CameraSession;
  readonly showGrid$: Observable<boolean>;
  readonly sequence$: Observable<CaptureSequenceStatus>;
  readonly onSnap: () => void;
  readonly onCancelSequence: () => void;
  readonly onClose: () => void;
  readonly onPresetChange: (presetId: ResolutionPresetId) => void;
  readonly onResetAuto: () => void;
  readonly onRefreshHardware: () => void;
}

export const CameraCardComponent = component((props: CameraCardProps) => {
  const videoEl$ = new BehaviorSubject<HTMLVideoElement | null>(null);
  const stageEl$ = new BehaviorSubject<HTMLElement | null>(null);
  const stageSize$ = new BehaviorSubject<{ readonly width: number; readonly height: number }>({ width: 0, height: 0 });
  const flashing$ = new BehaviorSubject(false);

  // Bind MediaStream once to <video> and track actual live sensor dimensions
  const bindVideoEffect$ = videoEl$.pipe(
    switchMap((video) => {
      if (!video) {
        props.session.videoElRef.current = null;
        return EMPTY;
      }

      props.session.videoElRef.current = video;
      if (video.srcObject !== props.session.stream) {
        video.srcObject = props.session.stream;
      }
      video.play().catch(() => {
        // Ignore autoplay promise rejections when muted/backgrounded
      });

      const syncDimensions = () => {
        const w = video.videoWidth;
        const h = video.videoHeight;
        const prev = props.session.state$.value;
        if (w > 0 && h > 0 && (prev.videoWidth !== w || prev.videoHeight !== h)) {
          props.session.state$.next({ ...prev, videoWidth: w, videoHeight: h });
        }
      };

      syncDimensions();

      return merge(fromEvent(video, "loadedmetadata"), fromEvent(video, "resize")).pipe(tap(syncDimensions));
    }),
  );

  // Observe viewfinder stage box dimensions for clip-free 90°/270° preview rotation scaling
  const stageResizeEffect$ = stageEl$.pipe(
    switchMap((stage) => {
      if (!stage) return EMPTY;
      return new Observable<void>((subscriber) => {
        const update = () => {
          const rect = stage.getBoundingClientRect();
          stageSize$.next({ width: rect.width, height: rect.height });
        };
        update();

        if (typeof ResizeObserver === "function") {
          const observer = new ResizeObserver(update);
          observer.observe(stage);
          return () => observer.disconnect();
        }
        const sub = fromEvent(window, "resize").subscribe(update);
        return () => {
          sub.unsubscribe();
          subscriber.complete();
        };
      });
    }),
  );

  // Trigger quick shutter flash animation when a capture fires
  const flashEffect$ = props.session.flash$.pipe(
    tap(() => flashing$.next(true)),
    switchMap(() => timer(180)),
    tap(() => flashing$.next(false)),
  );

  const label$ = props.session.state$.pipe(
    map((s) => s.label),
    distinctUntilChanged(),
  );

  const ptzBadge$ = props.session.state$.pipe(
    map((s) => (s.ptzRequested ? html`<span class="badge is-ptz" title="Opened with panTiltZoom: true">PTZ</span>` : nothing)),
  );

  const endedBanner$ = props.session.state$.pipe(map((s) => (s.isEnded ? html`<div class="ended-overlay">Camera stream ended</div>` : nothing)));

  const liveResBadge$ = props.session.state$.pipe(
    map((s) => {
      const w = s.videoWidth || s.trackSettings?.width || 0;
      const h = s.videoHeight || s.trackSettings?.height || 0;
      return w > 0 && h > 0 ? `${w} × ${h}` : "…";
    }),
    distinctUntilChanged(),
  );

  const maxPhotoBadge$ = props.session.state$.pipe(
    map((s) => formatMaxPhotoResolution(s.photoCapabilities)),
    distinctUntilChanged(),
  );

  const presetId$ = props.session.state$.pipe(
    map((s) => s.presetId),
    distinctUntilChanged(),
  );

  const videoTransformStyle$ = combineLatest([props.session.state$, stageSize$]).pipe(
    map(([state, stage]) => {
      const vw = state.videoWidth || state.trackSettings?.width || 16;
      const vh = state.videoHeight || state.trackSettings?.height || 9;
      const fitScale = computePreviewFitScale(vw, vh, stage.width, stage.height, state.transform.rotation);
      return `transform: ${buildCssTransform(state.transform, fitScale)}`;
    }),
    distinctUntilChanged(),
  );

  const flipHActive$ = props.session.state$.pipe(
    map((s) => s.transform.flipH),
    distinctUntilChanged(),
  );

  const flipVActive$ = props.session.state$.pipe(
    map((s) => s.transform.flipV),
    distinctUntilChanged(),
  );

  const isIdentity$ = props.session.state$.pipe(
    map((s) => isIdentityTransform(s.transform)),
    distinctUntilChanged(),
  );

  const transformSummary$ = props.session.state$.pipe(
    map((s) => formatTransformSummary(s.transform)),
    distinctUntilChanged(),
  );

  const canSnap$ = props.session.state$.pipe(
    map((s) => s.isEnded || s.isCapturing),
    distinctUntilChanged(),
  );

  const gridOverlay$ = props.showGrid$.pipe(
    map((show) =>
      show
        ? html`
            <div class="rule-of-thirds" aria-hidden="true">
              <span class="grid-v-1"></span>
              <span class="grid-v-2"></span>
              <span class="grid-h-1"></span>
              <span class="grid-h-2"></span>
            </div>
          `
        : nothing,
    ),
  );

  const sequenceOverlay$ = props.sequence$.pipe(
    map((seq) => {
      if (!seq.active || !seq.targetCameraIds.includes(props.session.id)) return nothing;
      if (seq.phase === "countdown") {
        return html`
          <div class="sequence-overlay">
            <span class="countdown-number">${seq.countdownRemaining}</span>
            <button type="button" class="overlay-cancel" @click=${props.onCancelSequence}>Cancel</button>
          </div>
        `;
      }
      if (seq.phase === "burst") {
        return html`
          <div class="sequence-overlay is-burst">
            <span class="burst-counter">Burst ${seq.burstShotCurrent} / ${seq.burstShotTotal}</span>
            <button type="button" class="overlay-cancel" @click=${props.onCancelSequence}>Stop</button>
          </div>
        `;
      }
      return nothing;
    }),
  );

  const updateTransform = (updater: (current: CameraSession["state$"]["value"]["transform"]) => CameraSession["state$"]["value"]["transform"]) => {
    const cur = props.session.state$.value;
    props.session.state$.next({ ...cur, transform: updater(cur.transform) });
  };

  const template = html`
    <article class="camera-card-component">
      <header class="card-header">
        <div class="card-title-row">
          <h2 class="camera-name">${observe(label$)}</h2>
          ${observe(ptzBadge$)}
        </div>
        <div class="card-meta-row">
          <span class="badge" title="Live sensor video stream resolution">${observe(liveResBadge$)}</span>
          <span class="badge" title="ImageCapture PhotoCapabilities max resolution">${observe(maxPhotoBadge$)}</span>
          <select
            class="preset-select"
            aria-label="Camera resolution preset"
            .value=${observe(presetId$)}
            @change=${(e: Event) => props.onPresetChange((e.target as HTMLSelectElement).value as ResolutionPresetId)}
          >
            ${RESOLUTION_PRESETS.map(
              (preset) => html`<option value=${preset.id} ?selected=${preset.id === props.session.state$.value.presetId}>${preset.label}</option>`,
            )}
          </select>
          <button type="button" class="close-btn" @click=${props.onClose}>Close</button>
        </div>
      </header>

      <div
        class="viewfinder-stage"
        ${ref((el) => {
          stageEl$.next(el instanceof HTMLElement ? el : null);
        })}
      >
        <video
          class="viewfinder-video"
          autoplay
          playsinline
          muted
          style=${observe(videoTransformStyle$)}
          ${ref((el) => {
            videoEl$.next(el instanceof HTMLVideoElement ? el : null);
          })}
        ></video>

        ${observe(gridOverlay$)}
        <div class=${observe(flashing$.pipe(map((on) => (on ? "shutter-flash is-flashing" : "shutter-flash"))))} aria-hidden="true"></div>
        ${observe(sequenceOverlay$)} ${observe(endedBanner$)}
      </div>

      <div class="viewfinder-bar">
        <button type="button" class="snap-btn" ?disabled=${observe(canSnap$)} @click=${props.onSnap}>Snap Photo</button>

        <div class="transform-controls" role="group" aria-label="Preview and capture transforms">
          <button type="button" class=${observe(flipHActive$.pipe(map((on) => (on ? "is-active" : ""))))} @click=${() => updateTransform(toggleFlipH)}>
            Flip H
          </button>
          <button type="button" class=${observe(flipVActive$.pipe(map((on) => (on ? "is-active" : ""))))} @click=${() => updateTransform(toggleFlipV)}>
            Flip V
          </button>
          <button type="button" @click=${() => updateTransform((t) => rotateTransform(t, -90))}>Rotate -90°</button>
          <button type="button" @click=${() => updateTransform((t) => rotateTransform(t, 90))}>Rotate +90°</button>
          <button type="button" ?disabled=${observe(isIdentity$)} @click=${() => updateTransform(resetTransform)}>Reset</button>
          <span class="transform-summary">${observe(transformSummary$)}</span>
        </div>
      </div>

      ${CameraControlsComponent({
        session: props.session,
        onResetAuto: props.onResetAuto,
        onRefreshHardware: props.onRefreshHardware,
      })}
    </article>
  `;

  return withEffect(template, bindVideoEffect$, stageResizeEffect$, flashEffect$);
});
