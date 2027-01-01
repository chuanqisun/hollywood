import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { distinctUntilChanged, map, Observable, tap } from "rxjs";
import { IDENTITY_TRANSFORM, buildCssTransform, buildFfmpegFilter, computePreviewFitScale, rotateTransform, toggleFlipH, toggleFlipV } from "../core/transform";
import type { ScreenAudioMode, ScreenSourceState, SourceEntry, TransformRecordMode, VideoContentHint, VideoTransform } from "../core/types";
import { component, observe, withEffect } from "../ui-kit";
import "./screen-panel.component.css";

export interface ScreenPanelProps {
  readonly entry: SourceEntry;
  readonly previewSuspended$: Observable<boolean>;
  readonly onRename: (label: string) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onSetAudioMode: (mode: ScreenAudioMode) => void;
  readonly onSetContentHint: (hint: VideoContentHint) => void;
  readonly onZoom: (action: "in" | "out" | "reset") => void;
  readonly onSnapFrame: (videoEl: HTMLVideoElement | null) => void;
}

export const ScreenPanel = component((props: ScreenPanelProps) => {
  const videoRef = createRef<HTMLVideoElement>();
  const stageRef = createRef<HTMLDivElement>();
  const state$ = props.entry.state$ as Observable<ScreenSourceState>;

  const transform$ = state$.pipe(
    map((s) => s.transform),
    distinctUntilChanged(),
  );

  const previewTransformStyle$ = state$.pipe(
    map((s) => {
      const stage = stageRef.value;
      const fit = stage ? computePreviewFitScale(stage.clientWidth, stage.clientHeight, s.width || 16, s.height || 9, s.transform.rotation) : 1;
      return `transform: ${buildCssTransform(s.transform, fit)}`;
    }),
    distinctUntilChanged(),
  );

  const ffmpegHint$ = state$.pipe(
    map((s) => {
      if (s.transformMode === "baked") return "Baked into recorded stream";
      const ff = buildFfmpegFilter(s.transform);
      return ff ? `Raw stream · post: ffmpeg -vf "${ff}"` : "Raw unmodified stream";
    }),
    distinctUntilChanged(),
  );

  const zoomControls$ = state$.pipe(
    map((s) => ({ canControlZoom: s.canControlZoom, zoomLevel: s.zoomLevel })),
    distinctUntilChanged((a, b) => a.canControlZoom === b.canControlZoom && a.zoomLevel === b.zoomLevel),
    map(({ canControlZoom, zoomLevel }) =>
      canControlZoom
        ? html`
            <div class="inline-row">
              <span>Tab Zoom (${zoomLevel !== null ? `${zoomLevel}%` : "—"})</span>
              <button type="button" @click=${() => props.onZoom("out")}>-</button>
              <button type="button" @click=${() => props.onZoom("reset")}>Reset</button>
              <button type="button" @click=${() => props.onZoom("in")}>+</button>
            </div>
          `
        : nothing,
    ),
  );

  const videoSyncEffect$ = props.previewSuspended$.pipe(
    tap((suspended) => {
      const el = videoRef.value;
      if (!el) return;
      if (el.srcObject !== props.entry.stream) {
        el.srcObject = props.entry.stream;
      }
      if (suspended) el.pause();
      else void el.play().catch(() => {});
    }),
  );

  const mountEffect$ = new Observable<void>(() => {
    const el = videoRef.value;
    if (el) {
      el.srcObject = props.entry.stream;
      void el.play().catch(() => {});
    }
    return () => {
      const cur = videoRef.value;
      if (cur) {
        cur.pause();
        cur.srcObject = null;
      }
    };
  });

  const template = html`
    <div class="screen-panel">
      <div class="preview-col">
        <div class="preview-stage" ${ref(stageRef)}>
          <video ${ref(videoRef)} autoplay playsinline muted ?hidden=${observe(props.previewSuspended$)} style=${observe(previewTransformStyle$)}></video>
          <div class="paused-note mono" ?hidden=${observe(props.previewSuspended$.pipe(map((s) => !s)))}>Preview paused while recording (stream active)</div>
        </div>

        <div class="inline-row">
          <button type="button" @click=${() => props.onSetTransform(toggleFlipH((props.entry.state$.value as ScreenSourceState).transform))}>Flip H</button>
          <button type="button" @click=${() => props.onSetTransform(toggleFlipV((props.entry.state$.value as ScreenSourceState).transform))}>Flip V</button>
          <button type="button" @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as ScreenSourceState).transform, -90))}>
            -90°
          </button>
          <button type="button" @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as ScreenSourceState).transform, 90))}>
            +90°
          </button>
          <button
            type="button"
            ?disabled=${observe(transform$.pipe(map((t) => !t.flipH && !t.flipV && t.rotation === 0)))}
            @click=${() => props.onSetTransform(IDENTITY_TRANSFORM)}
          >
            Reset
          </button>
          <button type="button" @click=${() => props.onSnapFrame(videoRef.value ?? null)}>Snap Frame</button>
        </div>

        <div class="mono muted note">${observe(ffmpegHint$)}</div>
      </div>

      <div class="controls-col">
        <div class="inline-row">
          <label>
            Name
            <input
              type="text"
              .value=${observe(state$.pipe(map((s) => s.label)))}
              @input=${(e: Event) => props.onRename((e.target as HTMLInputElement).value)}
            />
          </label>
        </div>

        <div class="inline-row">
          <label>
            Content hint
            <select
              .value=${observe(state$.pipe(map((s) => s.contentHint)))}
              @change=${(e: Event) => props.onSetContentHint((e.target as HTMLSelectElement).value as VideoContentHint)}
            >
              <option value="">Auto</option>
              <option value="text">Text (crisp UI/code)</option>
              <option value="detail">Detail</option>
              <option value="motion">Motion (video/animation)</option>
            </select>
          </label>

          <label>
            Transform recording
            <select
              .value=${observe(state$.pipe(map((s) => s.transformMode)))}
              @change=${(e: Event) => props.onSetTransformMode((e.target as HTMLSelectElement).value as TransformRecordMode)}
            >
              <option value="raw">Raw + metadata</option>
              <option value="baked">Bake via canvas</option>
            </select>
          </label>
        </div>

        <div class="inline-row">
          <label>
            Captured audio
            <select
              ?disabled=${observe(state$.pipe(map((s) => !s.hasAudioTrack)))}
              .value=${observe(state$.pipe(map((s) => s.audioMode)))}
              @change=${(e: Event) => props.onSetAudioMode((e.target as HTMLSelectElement).value as ScreenAudioMode)}
            >
              <option value="split">Split (separate video + audio files)</option>
              <option value="muxed">Muxed (single file)</option>
              <option value="video-only">Video only (drop audio)</option>
            </select>
          </label>
          <span class="mono muted">${observe(state$.pipe(map((s) => (s.hasAudioTrack ? "Audio track present" : "No audio track shared"))))}</span>
        </div>

        ${observe(zoomControls$)}

        <details class="sub-details">
          <summary>Raw Track Settings &amp; Capabilities</summary>
          <pre class="mono raw-json">
${observe(
  state$.pipe(
    map((s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities })),
    distinctUntilChanged((a, b) => a.settings === b.settings && a.capabilities === b.capabilities),
    map((obj) => JSON.stringify(obj, null, 2)),
  ),
)}</pre>
        </details>
      </div>
    </div>
  `;

  return withEffect(template, mountEffect$, videoSyncEffect$);
});
