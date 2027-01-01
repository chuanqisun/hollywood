import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, interval, map, Observable, tap } from "rxjs";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { formatBytes } from "../../shared/format";
import { select } from "../../shared/rx";
import { component, observe, withEffect } from "../../ui-kit";
import type { DeviceManager } from "../devices/device-manager";
import type { AudioEngine } from "./audio/audio-engine";
import { AudioPanel } from "./audio/audio-panel.component";
import { dbToNormalized } from "./audio/wav-encoder";
import { CameraPanel } from "./camera/camera-panel.component";
import { ScreenPanel } from "./screen/screen-panel.component";
import { buildCssTransform } from "./shared/transform";
import { createVideoBinding } from "./shared/video-binding";
import { formatSourceKindLabel, formatSourceSummary } from "./source-summary";
import type { AudioSourceHandle, CameraSourceHandle, ScreenSourceHandle, SourceHandle, SourceState } from "./types";
import "./source-row.component.css";

export interface SourceRowProps {
  readonly source: SourceHandle;
  readonly audioEngine: AudioEngine;
  readonly capabilities: EnvironmentCapabilities;
  readonly devices: DeviceManager;
  readonly expandedIds$: Observable<readonly string[]>;
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onToggleExpand: (multi: boolean) => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onSnapSource: (source: CameraSourceHandle | ScreenSourceHandle, videoEl: HTMLVideoElement | null) => void;
  readonly onRecaptureScreen: (source: ScreenSourceHandle) => void;
  readonly onRecaptureSystemAudio: (source: AudioSourceHandle) => void;
}

export const SourceRow = component((props: SourceRowProps) => {
  const { source } = props;
  const thumbMeterRef = createRef<HTMLCanvasElement>();
  const state$ = source.state$ as Observable<SourceState>;
  const isVisual = source.kind === "camera" || source.kind === "screen";

  const isExpanded$ = select(props.expandedIds$, (ids) => ids.includes(source.id));
  const previewPausedOnRec$ = select(
    combineLatest([props.isRecordingOrPaused$, select(state$, (s) => (s.kind === "camera" || s.kind === "screen" ? s.pausePreviewOnRec : false))]),
    ([rec, pauseOnRec]) => rec && pauseOnRec,
  );
  const thumbVideoPaused$ = select(combineLatest([previewPausedOnRec$, isExpanded$]), ([pausedOnRec, expanded]) => pausedOnRec || expanded);

  const thumbBinding = createVideoBinding(source.stream$, thumbVideoPaused$);
  const attachThumbVideoRef = (el: Element | undefined) => thumbBinding.attach(el instanceof HTMLVideoElement ? el : null);

  const rowClass$ = select(combineLatest([state$, props.isRecordingOrPaused$, isExpanded$]), ([s, rec, expanded]) => {
    const classes = ["source-row"];
    if (expanded) classes.push("is-expanded");
    if (s.ended) classes.push("is-ended");
    if (rec && s.armed && !s.ended) classes.push("is-recording");
    return classes.join(" ");
  });

  const thumbTransformStyle$ = select(state$, (s) => (s.kind === "camera" || s.kind === "screen" ? `transform: ${buildCssTransform(s.transform)}` : ""));
  const summaryText$ = isVisual
    ? select(combineLatest([state$, source.telemetry$]), ([s, tel]) => formatSourceSummary(s, tel))
    : select(combineLatest([state$, source.meter$]), ([s, meter]) => formatSourceSummary(s, undefined, meter));
  const liveBytes$ = select(state$, (s) => (s.recordingBytes > 0 ? formatBytes(s.recordingBytes) : ""));

  const visualBindEffect$ = isVisual ? thumbBinding.effect$ : new Observable<void>(() => {});

  const visualTelemetryEffect$ = isVisual
    ? interval(1000).pipe(
        tap(() => {
          const el = thumbBinding.element$.value as HTMLVideoElement | null;
          const settings = source.stream$.value.getVideoTracks()[0]?.getSettings?.();
          const elActive = el !== null && el.srcObject !== null && !el.paused;
          const w = (elActive && el.videoWidth > 0 ? el.videoWidth : settings?.width) ?? 0;
          const h = (elActive && el.videoHeight > 0 ? el.videoHeight : settings?.height) ?? 0;
          const quality = elActive && typeof el.getVideoPlaybackQuality === "function" ? el.getVideoPlaybackQuality() : null;
          source.updateTelemetry(w, h, quality ? quality.droppedVideoFrames : source.telemetry$.value.droppedFrames);
        }),
      )
    : new Observable<void>(() => {});

  const audioMeterEffect$ = !isVisual
    ? new Observable<void>(() => {
        let rafId = 0;
        let peakHold = 0;
        const draw = () => {
          const reading = source.sampleMeter(performance.now());
          const canvas = thumbMeterRef.value;
          if (reading) {
            peakHold = Math.max(dbToNormalized(reading.peakDb), peakHold * 0.96);
            const ctx = canvas?.getContext("2d");
            if (canvas && ctx) {
              const { width: w, height: h } = canvas;
              ctx.clearRect(0, 0, w, h);
              ctx.fillStyle = "rgba(255,255,255,0.12)";
              ctx.fillRect(0, 0, w, h);
              ctx.fillStyle = reading.clipped ? "#e5484d" : "#d4d4d8";
              ctx.fillRect(0, 0, Math.round(w * dbToNormalized(reading.rmsDb)), h);
              if (peakHold > 0.01) {
                ctx.fillStyle = reading.clipped ? "#e5484d" : "#ffffff";
                ctx.fillRect(Math.max(0, Math.round(w * peakHold) - 2), 0, 2, h);
              }
            }
          }
          rafId = requestAnimationFrame(draw);
        };
        rafId = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(rafId);
      })
    : new Observable<void>(() => {});

  const expandedPanel$ = isExpanded$.pipe(
    map((expanded) => {
      if (!expanded) return nothing;
      if (source.kind === "camera") {
        return CameraPanel({
          source,
          cameras$: props.devices.cameras$,
          videoMimeTypes: props.capabilities.videoMimeTypes,
          isRecordingOrPaused$: props.isRecordingOrPaused$,
          onSnapPhoto: (videoEl) => props.onSnapSource(source, videoEl),
        });
      }
      if (source.kind === "screen") {
        return ScreenPanel({
          source,
          videoMimeTypes: props.capabilities.videoMimeTypes,
          isRecordingOrPaused$: props.isRecordingOrPaused$,
          onRecapture: () => props.onRecaptureScreen(source),
          onSnapFrame: (videoEl) => props.onSnapSource(source, videoEl),
        });
      }
      return AudioPanel({
        source,
        audioEngine: props.audioEngine,
        audioMimeTypes: props.capabilities.audioMimeTypes,
        mics$: props.devices.mics$,
        speakers$: props.devices.speakers$,
        setSinkIdSupported: props.capabilities.setSinkId,
        onRecaptureSystemAudio: () => props.onRecaptureSystemAudio(source),
      });
    }),
  );

  const quickAction = () => {
    if (source.kind === "camera") {
      return html`<button
        type="button"
        title="Capture a still photo from this camera"
        @click=${() => props.onSnapSource(source, thumbBinding.element$.value as HTMLVideoElement | null)}
      >
        Snap
      </button>`;
    }
    if (source.kind === "mic" || source.kind === "system-audio") {
      return html`<button type="button" @click=${() => source.setMuted(!source.state$.value.muted)}>
        ${observe(select(source.state$, (s) => (s.muted ? "Unmute" : "Mute")))}
      </button>`;
    }
    return nothing;
  };

  const template = html`
    <li class=${observe(rowClass$)}>
      <div class="row-summary">
        <input
          type="checkbox"
          title="Arm for parallel recording"
          .checked=${observe(select(state$, (s) => s.armed))}
          ?disabled=${observe(select(state$, (s) => s.ended))}
          @change=${(e: Event) => source.setArmed((e.target as HTMLInputElement).checked)}
        />

        <div class="signal-slot">
          ${
            isVisual
              ? html`
                  <video
                    ${ref(attachThumbVideoRef)}
                    autoplay
                    playsinline
                    muted
                    ?hidden=${observe(thumbVideoPaused$)}
                    style=${observe(thumbTransformStyle$)}
                  ></video>
                  <span class="mono muted thumb-placeholder" ?hidden=${observe(thumbVideoPaused$.pipe(map((p) => !p)))}>
                    ${observe(select(combineLatest([previewPausedOnRec$, isExpanded$]), ([pausedOnRec, expanded]) => (pausedOnRec ? "Paused" : expanded ? "Expanded" : "")))}
                  </span>
                `
              : html`<canvas ${ref(thumbMeterRef)} width="96" height="20"></canvas>`
          }
        </div>

        <button
          type="button"
          class="row-trigger"
          aria-expanded=${observe(isExpanded$.pipe(map(String)))}
          @click=${(e: MouseEvent) => props.onToggleExpand(e.shiftKey)}
          title="Click to expand or collapse controls (Shift+Click to keep multiple open)"
        >
          <span class="row-title">
            <span class="disclosure muted">${observe(isExpanded$.pipe(map((open) => (open ? "▾" : "▸"))))}</span>
            <strong>${observe(select(state$, (s) => s.label))}</strong>
            <span class="muted kind-tag">${formatSourceKindLabel(source.kind)}</span>
            ${observe(state$.pipe(map((s) => (s.ended ? html`<span class="mono error-text">ENDED</span>` : nothing))))}
          </span>
          <span class="mono muted row-meta">${observe(summaryText$)}</span>
          ${observe(state$.pipe(map((s) => (s.error ? html`<span class="error-text">${s.error}</span>` : nothing))))}
        </button>

        <span class="mono muted live-bytes">${observe(liveBytes$)}</span>

        <div class="row-actions">
          ${quickAction()}
          <button type="button" class="btn-icon" title="Move up" @click=${() => props.onMove(-1)}>↑</button>
          <button type="button" class="btn-icon" title="Move down" @click=${() => props.onMove(1)}>↓</button>
          <button type="button" class="btn-icon" title="Remove source" @click=${props.onRemove}>×</button>
        </div>
      </div>

      ${observe(expandedPanel$)}
    </li>
  `;

  return withEffect(template, visualBindEffect$, visualTelemetryEffect$, audioMeterEffect$);
});
