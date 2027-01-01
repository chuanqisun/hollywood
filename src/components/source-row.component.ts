import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, interval, map, Observable, tap } from "rxjs";
import type { CameraControlKey } from "../core/camera-constraints";
import { formatBytes } from "../core/manifest";
import { formatSourceSummary } from "../core/summary";
import { buildCssTransform } from "../core/transform";
import type {
  AudioSourceState,
  CameraSourceState,
  DeviceOption,
  MicDspSettings,
  PhotoSettingsInput,
  ScreenAudioMode,
  SourceEntry,
  TransformRecordMode,
  VideoContentHint,
  VideoTransform,
} from "../core/types";
import { dbToNormalized } from "../core/wav-encoder";
import type { AudioEngine } from "../media/audio-engine";
import { component, observe, withEffect } from "../ui-kit";
import { AudioPanel } from "./audio-panel.component";
import { CameraPanel } from "./camera-panel.component";
import { ScreenPanel } from "./screen-panel.component";
import "./source-row.component.css";

export interface SourceRowProps {
  readonly entry: SourceEntry;
  readonly audioEngine: AudioEngine;
  readonly expandedIds$: Observable<readonly string[]>;
  readonly previewSuspended$: Observable<boolean>;
  readonly isRecording$: Observable<boolean>;
  readonly speakers$: Observable<readonly DeviceOption[]>;
  readonly setSinkIdSupported: boolean;
  readonly onToggleExpand: (multi: boolean) => void;
  readonly onToggleArm: (armed: boolean) => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onRename: (label: string) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onSetFormatPreset: (presetId: string) => void;
  readonly onApplyCameraControl: (key: CameraControlKey, value: string | number | boolean) => void;
  readonly onResetCameraControls: () => void;
  readonly onUpdatePhotoConfig: (patch: Partial<Pick<CameraSourceState, "photoFormat" | "photoQuality" | "photoApplyTransform" | "photoEngine">>) => void;
  readonly onUpdatePhotoSettings: (patch: Partial<PhotoSettingsInput>) => void;
  readonly onSnapPhoto: (videoEl: HTMLVideoElement | null) => void;
  readonly onSetScreenAudioMode: (mode: ScreenAudioMode) => void;
  readonly onSetScreenContentHint: (hint: VideoContentHint) => void;
  readonly onScreenZoom: (action: "in" | "out" | "reset") => void;
  readonly onSetAudioGain: (gain: number) => void;
  readonly onSetAudioMuted: (muted: boolean) => void;
  readonly onSetAudioRecordProcessed: (processed: boolean) => void;
  readonly onSetAudioMonitor: (enabled: boolean, sinkId: string) => void;
  readonly onApplyMicDsp: (dsp: MicDspSettings) => void;
  readonly onResetAudioClips: () => void;
  readonly onAudioMeterSample: (rmsDb: number, peakDb: number, clipped: boolean) => void;
  readonly onVideoTelemetrySample: (width: number, height: number, droppedFrames: number) => void;
}

export const SourceRow = component((props: SourceRowProps) => {
  const thumbVideoRef = createRef<HTMLVideoElement>();
  const thumbMeterRef = createRef<HTMLCanvasElement>();

  const state$ = props.entry.state$;
  const isVisual = props.entry.kind === "camera" || props.entry.kind === "screen";
  const isExpanded$ = props.expandedIds$.pipe(
    map((ids) => ids.includes(props.entry.id)),
    distinctUntilChanged(),
  );

  // Pause compact thumbnail video when recording preview is suspended OR when expanded panel is showing the large preview
  const thumbVideoPaused$ = combineLatest([props.previewSuspended$, isExpanded$]).pipe(
    map(([suspended, expanded]) => suspended || expanded),
    distinctUntilChanged(),
  );

  const rowClass$ = combineLatest([state$, props.isRecording$, isExpanded$]).pipe(
    map(([s, rec, expanded]) => {
      const classes = ["source-row"];
      if (expanded) classes.push("is-expanded");
      if (s.ended) classes.push("is-ended");
      if (rec && s.armed && !s.ended) classes.push("is-recording");
      return classes.join(" ");
    }),
    distinctUntilChanged(),
  );

  const thumbTransformStyle$ = state$.pipe(
    map((s) => (s.kind === "camera" || s.kind === "screen" ? `transform: ${buildCssTransform(s.transform)}` : "")),
    distinctUntilChanged(),
  );

  const metadataLine$ = state$.pipe(
    map((s) => formatSourceSummary(s)),
    distinctUntilChanged(),
  );

  const liveBytes$ = state$.pipe(
    map((s) => (s.recordingBytes > 0 ? formatBytes(s.recordingBytes) : "")),
    distinctUntilChanged(),
  );

  const visualSyncEffect$ = isVisual
    ? thumbVideoPaused$.pipe(
        tap((paused) => {
          const el = thumbVideoRef.value;
          if (!el) return;
          if (el.srcObject !== props.entry.stream) {
            el.srcObject = props.entry.stream;
          }
          if (paused) el.pause();
          else void el.play().catch(() => {});
        }),
      )
    : new Observable<void>(() => {});

  const visualMountEffect$ = isVisual
    ? new Observable<void>(() => {
        const el = thumbVideoRef.value;
        if (el) {
          el.srcObject = props.entry.stream;
          void el.play().catch(() => {});
        }
        return () => {
          const cur = thumbVideoRef.value;
          if (cur) {
            cur.pause();
            cur.srcObject = null;
          }
        };
      })
    : new Observable<void>(() => {});

  const visualTelemetryEffect$ = isVisual
    ? interval(1000).pipe(
        tap(() => {
          const el = thumbVideoRef.value;
          const track = props.entry.stream.getVideoTracks()[0];
          const settings = track?.getSettings?.();
          const w = (el && el.videoWidth > 0 ? el.videoWidth : settings?.width) ?? 0;
          const h = (el && el.videoHeight > 0 ? el.videoHeight : settings?.height) ?? 0;
          const quality = el && typeof el.getVideoPlaybackQuality === "function" ? el.getVideoPlaybackQuality() : null;
          props.onVideoTelemetrySample(w, h, quality?.droppedVideoFrames ?? 0);
        }),
      )
    : new Observable<void>(() => {});

  const audioMeterEffect$ = !isVisual
    ? new Observable<void>(() => {
        let rafId = 0;
        let lastStatePush = 0;
        let peakHold = 0;

        const draw = () => {
          const branch = props.audioEngine.getBranch(props.entry.id);
          const canvas = thumbMeterRef.value;
          if (branch) {
            const reading = branch.sampleMeter();
            const normRms = dbToNormalized(reading.rmsDb);
            const normPeak = dbToNormalized(reading.peakDb);
            peakHold = Math.max(normPeak, peakHold * 0.96);

            if (canvas) {
              const ctx = canvas.getContext("2d");
              if (ctx) {
                const w = canvas.width;
                const h = canvas.height;
                ctx.clearRect(0, 0, w, h);
                ctx.fillStyle = "rgba(255,255,255,0.12)";
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = reading.clipped ? "#e5484d" : "#d4d4d8";
                ctx.fillRect(0, 0, Math.round(w * normRms), h);
                if (peakHold > 0.01) {
                  ctx.fillStyle = reading.clipped ? "#e5484d" : "#ffffff";
                  ctx.fillRect(Math.max(0, Math.round(w * peakHold) - 2), 0, 2, h);
                }
              }
            }

            const now = performance.now();
            if (now - lastStatePush >= 120 || reading.clipped) {
              lastStatePush = now;
              props.onAudioMeterSample(reading.rmsDb, reading.peakDb, reading.clipped);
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
      if (props.entry.kind === "camera") {
        return CameraPanel({
          entry: props.entry,
          previewSuspended$: props.previewSuspended$,
          onRename: props.onRename,
          onSetTransform: props.onSetTransform,
          onSetTransformMode: props.onSetTransformMode,
          onSetFormatPreset: props.onSetFormatPreset,
          onApplyControl: props.onApplyCameraControl,
          onResetControls: props.onResetCameraControls,
          onUpdatePhotoConfig: props.onUpdatePhotoConfig,
          onUpdatePhotoSettings: props.onUpdatePhotoSettings,
          onSnapPhoto: props.onSnapPhoto,
        });
      }
      if (props.entry.kind === "screen") {
        return ScreenPanel({
          entry: props.entry,
          previewSuspended$: props.previewSuspended$,
          onRename: props.onRename,
          onSetTransform: props.onSetTransform,
          onSetTransformMode: props.onSetTransformMode,
          onSetAudioMode: props.onSetScreenAudioMode,
          onSetContentHint: props.onSetScreenContentHint,
          onZoom: props.onScreenZoom,
          onSnapFrame: props.onSnapPhoto,
        });
      }
      return AudioPanel({
        entry: props.entry,
        audioEngine: props.audioEngine,
        speakers$: props.speakers$,
        setSinkIdSupported: props.setSinkIdSupported,
        onRename: props.onRename,
        onSetGain: props.onSetAudioGain,
        onSetMuted: props.onSetAudioMuted,
        onSetRecordProcessed: props.onSetAudioRecordProcessed,
        onSetMonitor: props.onSetAudioMonitor,
        onApplyDsp: props.onApplyMicDsp,
        onResetClips: props.onResetAudioClips,
      });
    }),
  );

  const quickAction = () => {
    if (props.entry.kind === "camera") {
      return html`<button type="button" @click=${() => props.onSnapPhoto(thumbVideoRef.value ?? null)}>Snap</button>`;
    }
    if (props.entry.kind === "mic" || props.entry.kind === "system-audio") {
      return html`
        <button
          type="button"
          @click=${() => {
            const cur = props.entry.state$.value as AudioSourceState;
            props.onSetAudioMuted(!cur.muted);
          }}
        >
          ${observe(state$.pipe(map((s) => ((s as AudioSourceState).muted ? "Unmute" : "Mute"))))}
        </button>
      `;
    }
    return nothing;
  };

  const template = html`
    <li class=${observe(rowClass$)}>
      <div class="row-summary">
        <input
          type="checkbox"
          title="Arm for parallel recording"
          .checked=${observe(state$.pipe(map((s) => s.armed)))}
          ?disabled=${observe(state$.pipe(map((s) => s.ended)))}
          @change=${(e: Event) => props.onToggleArm((e.target as HTMLInputElement).checked)}
        />

        <div class="signal-slot" @click=${(e: MouseEvent) => props.onToggleExpand(e.shiftKey)}>
          ${
            isVisual
              ? html`
                  <video ${ref(thumbVideoRef)} autoplay playsinline muted ?hidden=${observe(thumbVideoPaused$)} style=${observe(thumbTransformStyle$)}></video>
                  <span class="mono muted thumb-placeholder" ?hidden=${observe(thumbVideoPaused$.pipe(map((p) => !p)))}>
                    ${observe(
                      combineLatest([props.previewSuspended$, isExpanded$]).pipe(
                        map(([suspended, expanded]) => (suspended ? "Paused" : expanded ? "Expanded" : "")),
                      ),
                    )}
                  </span>
                `
              : html`<canvas ${ref(thumbMeterRef)} width="96" height="20"></canvas>`
          }
        </div>

        <button
          type="button"
          class="row-trigger"
          @click=${(e: MouseEvent) => props.onToggleExpand(e.shiftKey)}
          title="Click to enlarge and tweak (Shift+Click to keep multiple open)"
        >
          <span class="row-title">
            <strong>${observe(state$.pipe(map((s) => s.label)))}</strong>
            <span class="mono muted kind-tag">[${props.entry.kind}]</span>
            ${observe(state$.pipe(map((s) => (s.ended ? html`<span class="mono error-text">ENDED</span>` : nothing))))}
          </span>
          <span class="mono muted row-meta">${observe(metadataLine$)}</span>
          ${observe(state$.pipe(map((s) => (s.error ? html`<span class="error-text">${s.error}</span>` : nothing))))}
        </button>

        <span class="mono muted live-bytes">${observe(liveBytes$)}</span>

        <div class="row-actions">
          ${quickAction()}
          <button type="button" title="Move up" @click=${() => props.onMove(-1)}>↑</button>
          <button type="button" title="Move down" @click=${() => props.onMove(1)}>↓</button>
          <button type="button" @click=${(e: MouseEvent) => props.onToggleExpand(e.shiftKey)}>
            ${observe(isExpanded$.pipe(map((open) => (open ? "Collapse" : "Enlarge"))))}
          </button>
          <button type="button" title="Remove source" @click=${props.onRemove}>×</button>
        </div>
      </div>

      ${observe(expandedPanel$)}
    </li>
  `;

  return withEffect(template, visualMountEffect$, visualSyncEffect$, visualTelemetryEffect$, audioMeterEffect$);
});
