import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, interval, map, Observable, tap } from "rxjs";
import type { CameraControlKey } from "../core/camera-constraints";
import { formatBytes } from "../core/manifest";
import { formatSourceSummary, formatSourceSummaryTokens } from "../core/summary";
import { buildCssTransform } from "../core/transform";
import { createVideoBinding } from "../core/video-binding";
import type {
  AudioSourceState,
  CameraSourceState,
  DeviceOption,
  MicDspSettings,
  PhotoSettingsInput,
  ScreenAudioMode,
  ScreenCaptureOptionsInput,
  ScreenSourceState,
  SourceEntry,
  SystemAudioOptionsInput,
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
  readonly videoMimeTypes: readonly string[];
  readonly audioMimeTypes: readonly string[];
  readonly expandedIds$: Observable<readonly string[]>;
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly cameras$: Observable<readonly DeviceOption[]>;
  readonly mics$: Observable<readonly DeviceOption[]>;
  readonly speakers$: Observable<readonly DeviceOption[]>;
  readonly setSinkIdSupported: boolean;
  readonly onToggleExpand: (multi: boolean) => void;
  readonly onToggleArm: (armed: boolean) => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onRename: (label: string) => void;
  readonly onSwitchCameraDeviceOrPtz: (deviceId: string, requestPtz: boolean) => void;
  readonly onApplyCameraDimensions: (width: number, height: number, frameRate?: number) => void;
  readonly onUpdateCameraRecording: (patch: Partial<Pick<CameraSourceState, "videoMimeType" | "videoBitsPerSecond" | "pausePreviewOnRec">>) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onApplyCameraControl: (key: CameraControlKey, value: string | number | boolean) => void;
  readonly onResetCameraControls: () => void;
  readonly onUpdatePhotoConfig: (patch: Partial<Pick<CameraSourceState, "photoFormat" | "photoQuality" | "photoApplyTransform" | "photoEngine">>) => void;
  readonly onUpdatePhotoSettings: (patch: Partial<PhotoSettingsInput>) => void;
  readonly onSnapPhoto: (videoEl: HTMLVideoElement | null) => void;
  readonly onUpdateScreenCaptureOptions: (patch: Partial<ScreenCaptureOptionsInput>) => void;
  readonly onRecaptureScreen: () => void;
  readonly onUpdateScreenRecording: (
    patch: Partial<
      Pick<ScreenSourceState, "videoMimeType" | "videoBitsPerSecond" | "audioEngine" | "audioMimeType" | "audioBitsPerSecond" | "pausePreviewOnRec">
    >,
  ) => void;
  readonly onSetScreenAudioMode: (mode: ScreenAudioMode) => void;
  readonly onSetScreenContentHint: (hint: VideoContentHint) => void;
  readonly onScreenZoom: (action: "in" | "out" | "reset") => void;
  readonly onSwitchMicDevice: (deviceId: string) => void;
  readonly onUpdateSystemAudioOptions: (patch: Partial<SystemAudioOptionsInput>) => void;
  readonly onRecaptureSystemAudio: () => void;
  readonly onUpdateAudioRecording: (patch: Partial<Pick<AudioSourceState, "audioEngine" | "audioMimeType" | "audioBitsPerSecond">>) => void;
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
  const thumbMeterRef = createRef<HTMLCanvasElement>();

  const state$ = props.entry.state$;
  const isVisual = props.entry.kind === "camera" || props.entry.kind === "screen";
  const isExpanded$ = props.expandedIds$.pipe(
    map((ids) => ids.includes(props.entry.id)),
    distinctUntilChanged(),
  );

  const previewPausedOnRec$ = combineLatest([
    props.isRecordingOrPaused$,
    state$.pipe(
      map((s) => (s.kind === "camera" || s.kind === "screen" ? s.pausePreviewOnRec : false)),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(([rec, pauseOnRec]) => rec && pauseOnRec),
    distinctUntilChanged(),
  );

  // Detach & pause compact thumbnail video when recording preview is paused OR when expanded panel is showing the large preview
  const thumbVideoPaused$ = combineLatest([previewPausedOnRec$, isExpanded$]).pipe(
    map(([pausedOnRec, expanded]) => pausedOnRec || expanded),
    distinctUntilChanged(),
  );

  const thumbBinding = createVideoBinding(props.entry.stream$, thumbVideoPaused$);
  const attachThumbVideoRef = (el: Element | undefined) => thumbBinding.attach(el instanceof HTMLVideoElement ? el : null);

  const rowClass$ = combineLatest([state$, props.isRecordingOrPaused$, isExpanded$]).pipe(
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

  const metadataTokens$ = state$.pipe(
    distinctUntilChanged((a, b) => formatSourceSummary(a) === formatSourceSummary(b)),
    map((s) => {
      const tokens = formatSourceSummaryTokens(s);
      return tokens.map((tok, i) => html`${i > 0 ? " · " : ""}${tok.title ? html`<abbr title=${tok.title}>${tok.text}</abbr>` : tok.text}`);
    }),
  );

  const liveBytes$ = state$.pipe(
    map((s) => (s.recordingBytes > 0 ? formatBytes(s.recordingBytes) : "")),
    distinctUntilChanged(),
  );

  const visualBindEffect$ = isVisual ? thumbBinding.effect$ : new Observable<void>(() => {});

  const visualTelemetryEffect$ = isVisual
    ? interval(1000).pipe(
        tap(() => {
          const el = thumbBinding.element$.value as HTMLVideoElement | null;
          const track = props.entry.stream$.value.getVideoTracks()[0];
          const settings = track?.getSettings?.();
          const elActive = el !== null && el.srcObject !== null && !el.paused;
          const w = (elActive && el.videoWidth > 0 ? el.videoWidth : settings?.width) ?? 0;
          const h = (elActive && el.videoHeight > 0 ? el.videoHeight : settings?.height) ?? 0;
          const quality = elActive && typeof el.getVideoPlaybackQuality === "function" ? el.getVideoPlaybackQuality() : null;
          const cur = props.entry.state$.value;
          const dropped = quality ? quality.droppedVideoFrames : cur.kind === "camera" || cur.kind === "screen" ? cur.droppedFrames : 0;
          props.onVideoTelemetrySample(w, h, dropped);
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
          cameras$: props.cameras$,
          videoMimeTypes: props.videoMimeTypes,
          isRecordingOrPaused$: props.isRecordingOrPaused$,
          onRename: props.onRename,
          onSwitchDeviceOrPtz: props.onSwitchCameraDeviceOrPtz,
          onApplyDimensions: props.onApplyCameraDimensions,
          onUpdateRecordingSettings: props.onUpdateCameraRecording,
          onSetTransform: props.onSetTransform,
          onSetTransformMode: props.onSetTransformMode,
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
          videoMimeTypes: props.videoMimeTypes,
          audioMimeTypes: props.audioMimeTypes,
          isRecordingOrPaused$: props.isRecordingOrPaused$,
          onRename: props.onRename,
          onUpdateCaptureOptions: props.onUpdateScreenCaptureOptions,
          onRecapture: props.onRecaptureScreen,
          onUpdateRecordingSettings: props.onUpdateScreenRecording,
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
        audioMimeTypes: props.audioMimeTypes,
        mics$: props.mics$,
        speakers$: props.speakers$,
        setSinkIdSupported: props.setSinkIdSupported,
        onRename: props.onRename,
        onSwitchMicDevice: props.onSwitchMicDevice,
        onUpdateSystemAudioOptions: props.onUpdateSystemAudioOptions,
        onRecaptureSystemAudio: props.onRecaptureSystemAudio,
        onUpdateRecordingSettings: props.onUpdateAudioRecording,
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
      return html`<button
        type="button"
        title="Capture a still photo from this camera"
        @click=${() => props.onSnapPhoto(thumbBinding.element$.value as HTMLVideoElement | null)}
      >
        Snap
      </button>`;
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
          ${observe(
            state$.pipe(
              map((s) => ((s as AudioSourceState).muted ? "Unmute" : "Mute")),
              distinctUntilChanged(),
            ),
          )}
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
          .checked=${observe(
            state$.pipe(
              map((s) => s.armed),
              distinctUntilChanged(),
            ),
          )}
          ?disabled=${observe(
            state$.pipe(
              map((s) => s.ended),
              distinctUntilChanged(),
            ),
          )}
          @change=${(e: Event) => props.onToggleArm((e.target as HTMLInputElement).checked)}
        />

        <div class="signal-slot" @click=${(e: MouseEvent) => props.onToggleExpand(e.shiftKey)}>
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
                    ${observe(
                      combineLatest([previewPausedOnRec$, isExpanded$]).pipe(
                        map(([pausedOnRec, expanded]) => (pausedOnRec ? "Paused" : expanded ? "Expanded" : "")),
                        distinctUntilChanged(),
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
          title="Click to expand or collapse controls (Shift+Click to keep multiple open)"
        >
          <span class="row-title">
            <span class="disclosure muted">${observe(isExpanded$.pipe(map((open) => (open ? "▾" : "▸"))))}</span>
            <strong
              >${observe(
                state$.pipe(
                  map((s) => s.label),
                  distinctUntilChanged(),
                ),
              )}</strong
            >
            <span class="mono muted kind-tag">[${props.entry.kind}]</span>
            ${observe(state$.pipe(map((s) => (s.ended ? html`<span class="mono error-text">ENDED</span>` : nothing))))}
          </span>
          <span class="mono muted row-meta">${observe(metadataTokens$)}</span>
          ${observe(state$.pipe(map((s) => (s.error ? html`<span class="error-text">${s.error}</span>` : nothing))))}
        </button>

        <span class="mono muted live-bytes">${observe(liveBytes$)}</span>

        <div class="row-actions">
          ${quickAction()}
          <button type="button" title="Move up" @click=${() => props.onMove(-1)}>↑</button>
          <button type="button" title="Move down" @click=${() => props.onMove(1)}>↓</button>
          <button type="button" title="Remove source" @click=${props.onRemove}>×</button>
        </div>
      </div>

      ${observe(expandedPanel$)}
    </li>
  `;

  return withEffect(template, visualBindEffect$, visualTelemetryEffect$, audioMeterEffect$);
});
