import { html, nothing } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, Observable, combineLatest, distinctUntilChanged, interval, map, switchMap, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { formatBytes } from "./manifest";
import {
  applyContentHintLive,
  applyRegionOrElementCapture,
  patchSurfaceState,
  readControllerZoomState,
  refreshSurfaceTelemetry,
  runControllerZoomAction,
  toggleControllerWheelForward,
} from "./surface-capture";
import "./surface-card.component.css";
import { IDENTITY_TRANSFORM, buildFfmpegFilter, buildPreviewTransformCss, isIdentityTransform, rotateClockwise } from "./transform";
import type { CapabilityReport, ContentHintOption, SurfaceAudioMode, SurfaceEntry, TransformRecordMode } from "./types";

export interface SurfaceCardProps {
  readonly entry: SurfaceEntry;
  readonly isRecordingSession$: Observable<boolean>;
  readonly capabilities: CapabilityReport;
  readonly getRegionTargetElement: () => HTMLElement | null;
  readonly onRegisterVideoEl: (id: string, el: HTMLVideoElement | null) => void;
  readonly onSurfaceEnded: (id: string) => void;
  readonly onRemove: (id: string) => void;
}

export const SurfaceCard = component((props: SurfaceCardProps) => {
  const { entry } = props;
  const state$ = entry.state$;
  const videoEl$ = new BehaviorSubject<HTMLVideoElement | null>(null);
  const inspectorOpen$ = new BehaviorSubject(false);

  // Derived reactive streams (defined once for tight DOM bindings)
  const label$ = state$.pipe(
    map((s) => s.label),
    distinctUntilChanged(),
  );
  const armed$ = state$.pipe(
    map((s) => s.armed),
    distinctUntilChanged(),
  );
  const status$ = state$.pipe(
    map((s) => s.status),
    distinctUntilChanged(),
  );
  const isEnded$ = status$.pipe(
    map((status) => status === "ended"),
    distinctUntilChanged(),
  );
  const cardClass$ = status$.pipe(
    map((status) => `surface-card is-${status}`),
    distinctUntilChanged(),
  );
  const statusText$ = status$.pipe(
    map((status) => status.toUpperCase()),
    distinctUntilChanged(),
  );
  const disableRecordMode$ = combineLatest([props.isRecordingSession$, isEnded$]).pipe(
    map(([recording, ended]) => recording || ended),
    distinctUntilChanged(),
  );

  const videoTransformStyle$ = state$.pipe(
    map((s) => `transform: ${buildPreviewTransformCss(s.transform, s.width, s.height, 16 / 9).transform}`),
    distinctUntilChanged(),
  );

  const displaySurface$ = state$.pipe(
    map((s) => s.displaySurface),
    distinctUntilChanged(),
  );
  const resolutionBadge$ = state$.pipe(
    map((s) => {
      const dims = s.width > 0 && s.height > 0 ? `${s.width}×${s.height}` : "—";
      const fps = s.frameRate !== null ? ` @ ${s.frameRate}fps` : "";
      return `${dims}${fps}`;
    }),
    distinctUntilChanged(),
  );
  const cursorBadge$ = state$.pipe(
    map((s) => `cursor:${s.cursor}`),
    distinctUntilChanged(),
  );
  const hasAudio$ = state$.pipe(
    map((s) => s.hasAudio),
    distinctUntilChanged(),
  );
  const audioBadgeText$ = state$.pipe(
    map((s) => (s.hasAudio ? "Audio ✓" : "No Audio")),
    distinctUntilChanged(),
  );
  const audioBadgeClass$ = hasAudio$.pipe(map((has) => (has ? "meta-badge is-ok" : "meta-badge")));
  const contentHint$ = state$.pipe(
    map((s) => s.contentHint),
    distinctUntilChanged(),
  );
  const audioMode$ = state$.pipe(
    map((s) => s.audioMode),
    distinctUntilChanged(),
  );
  const transformMode$ = state$.pipe(
    map((s) => s.transformMode),
    distinctUntilChanged(),
  );
  const flipHActive$ = state$.pipe(
    map((s) => s.transform.flipH),
    distinctUntilChanged(),
  );
  const flipVActive$ = state$.pipe(
    map((s) => s.transform.flipV),
    distinctUntilChanged(),
  );
  const rotateLabel$ = state$.pipe(
    map((s) => `Rotate ${s.transform.rotate}°`),
    distinctUntilChanged(),
  );
  const transformResetDisabled$ = state$.pipe(
    map((s) => isIdentityTransform(s.transform)),
    distinctUntilChanged(),
  );
  const transformSummary$ = state$.pipe(
    map((s) => {
      const filter = buildFfmpegFilter(s.transform);
      if (!filter) return "Native (no transform)";
      return s.transformMode === "baked" ? `Baked canvas (${filter})` : `Raw + metadata (${filter})`;
    }),
    distinctUntilChanged(),
  );

  const telemetryOverlay$ = state$.pipe(
    map((s) => {
      const totalBytes = s.recordedVideoBytes + s.recordedAudioBytes;
      const bytesPart =
        totalBytes > 0
          ? s.recordedAudioBytes > 0
            ? `V:${formatBytes(s.recordedVideoBytes)} A:${formatBytes(s.recordedAudioBytes)}`
            : formatBytes(totalBytes)
          : "";
      const framesPart = s.totalFrames > 0 ? `drop ${s.droppedFrames}/${s.totalFrames}` : "";
      return [bytesPart, framesPart].filter(Boolean).join(" · ");
    }),
    distinctUntilChanged(),
  );

  // CaptureController zoom & wheel forwarding streams
  const zoomReadout$ = state$.pipe(
    map((s) => (s.zoomLevel !== null ? `${s.zoomLevel}%` : "—")),
    distinctUntilChanged(),
  );
  const zoomButtonsDisabled$ = state$.pipe(
    map((s) => !s.zoomSupported || s.status === "ended"),
    distinctUntilChanged(),
  );
  const wheelButtonDisabled$ = state$.pipe(
    map((s) => !s.wheelForwardSupported || s.status === "ended"),
    distinctUntilChanged(),
  );
  const wheelButtonLabel$ = state$.pipe(
    map((s) => (s.wheelForwardActive ? "Unbind Wheel" : "Forward Wheel")),
    distinctUntilChanged(),
  );
  const wheelButtonClass$ = state$.pipe(
    map((s) => (s.wheelForwardActive ? "is-active" : "")),
    distinctUntilChanged(),
  );
  const controllerNote$ = state$.pipe(
    map((s) => {
      if (!entry.controller) return "CaptureController unsupported";
      if (!s.zoomSupported) return `Tab zoom unavailable (${s.displaySurface})`;
      return s.supportedZoomLevels.length > 0 ? `${s.supportedZoomLevels[0]}%–${s.supportedZoomLevels[s.supportedZoomLevels.length - 1]}%` : "Zoom ready";
    }),
    distinctUntilChanged(),
  );
  const focusBehaviorText$ = state$.pipe(
    map((s) => s.focusBehaviorApplied),
    distinctUntilChanged(),
  );

  // Region / Element Capture streams
  const regionMode$ = state$.pipe(
    map((s) => s.regionMode),
    distinctUntilChanged(),
  );
  const regionStatus$ = state$.pipe(
    map((s) => s.regionStatus),
    distinctUntilChanged(),
  );
  const canCrop$ = isEnded$.pipe(map((ended) => !ended && props.capabilities.regionCapture && typeof entry.videoTrack.cropTo === "function"));
  const canRestrict$ = isEnded$.pipe(map((ended) => !ended && props.capabilities.elementCapture && typeof entry.videoTrack.restrictTo === "function"));
  const canClearRegion$ = combineLatest([regionMode$, isEnded$]).pipe(map(([mode, ended]) => !ended && mode !== "none"));

  const lastError$ = state$.pipe(
    map((s) => s.lastError),
    distinctUntilChanged(),
  );

  // Raw inspector JSON only formatted while <details> is expanded
  const inspectorJson$ = combineLatest([inspectorOpen$, state$]).pipe(
    map(([open, s]) => {
      if (!open) return "";
      return JSON.stringify(
        {
          videoSettings: s.settingsSnapshot,
          videoCapabilities: s.capabilitiesSnapshot,
          audioSettings: s.audioSettingsSnapshot,
          captureOptions: entry.captureOptionsSummary,
        },
        null,
        2,
      );
    }),
    distinctUntilChanged(),
  );

  // Mounted side-effects
  const videoAttachEffect$ = videoEl$.pipe(
    distinctUntilChanged(),
    switchMap(
      (el) =>
        new Observable<void>(() => {
          props.onRegisterVideoEl(entry.id, el);
          if (!el) return undefined;

          el.muted = true;
          el.playsInline = true;
          el.autoplay = true;
          if (el.srcObject !== entry.stream) {
            el.srcObject = entry.stream;
            void el.play().catch(() => {});
          }

          const onVideoMetrics = (): void => {
            refreshSurfaceTelemetry(entry, el);
          };
          el.addEventListener("resize", onVideoMetrics);
          el.addEventListener("loadedmetadata", onVideoMetrics);
          onVideoMetrics();

          return () => {
            el.removeEventListener("resize", onVideoMetrics);
            el.removeEventListener("loadedmetadata", onVideoMetrics);
            props.onRegisterVideoEl(entry.id, null);
            el.srcObject = null;
          };
        }),
    ),
  );

  const trackEndedEffect$ = new Observable<void>(() => {
    const onVideoEnded = (): void => {
      patchSurfaceState(entry, { status: "ended", wheelForwardActive: false });
      props.onSurfaceEnded(entry.id);
    };
    const onAudioEnded = (): void => {
      patchSurfaceState(entry, { hasAudio: false });
    };

    entry.videoTrack.addEventListener("ended", onVideoEnded);
    entry.audioTrack?.addEventListener("ended", onAudioEnded);

    return () => {
      entry.videoTrack.removeEventListener("ended", onVideoEnded);
      entry.audioTrack?.removeEventListener("ended", onAudioEnded);
    };
  });

  const controllerZoomEffect$ = new Observable<void>(() => {
    const controller = entry.controller;
    if (!controller || typeof controller.addEventListener !== "function") return undefined;

    const onZoomChange = (): void => {
      const zoomInfo = readControllerZoomState(controller);
      patchSurfaceState(entry, {
        zoomLevel: zoomInfo.zoomLevel,
        supportedZoomLevels: zoomInfo.supportedZoomLevels,
        zoomSupported: zoomInfo.zoomSupported,
      });
    };

    controller.addEventListener("zoomlevelchange", onZoomChange);
    return () => {
      controller.removeEventListener?.("zoomlevelchange", onZoomChange);
    };
  });

  const telemetryPollEffect$ = interval(500).pipe(
    tap(() => {
      refreshSurfaceTelemetry(entry, videoEl$.value);
    }),
  );

  const template = html`
    <article class=${observe(cardClass$)}>
      <header class="card-header">
        <label class="arm-toggle" title="Arm this surface for parallel multi-surface recording">
          <input
            type="checkbox"
            .checked=${observe(armed$)}
            ?disabled=${observe(disableRecordMode$)}
            @change=${(e: Event) => patchSurfaceState(entry, { armed: (e.target as HTMLInputElement).checked })}
          />
          <span>Arm</span>
        </label>

        <input
          type="text"
          class="label-input"
          aria-label="Surface label"
          .value=${observe(label$)}
          @input=${(e: Event) => patchSurfaceState(entry, { label: (e.target as HTMLInputElement).value })}
        />

        <span class="surface-status">${observe(statusText$)}</span>

        <button class="btn-remove" @click=${() => props.onRemove(entry.id)} title="Stop sharing and remove this surface">Stop / Remove</button>
      </header>

      <div class="preview-frame">
        <video
          muted
          playsinline
          autoplay
          style=${observe(videoTransformStyle$)}
          ${ref((el) => {
            videoEl$.next((el as HTMLVideoElement | undefined) ?? null);
          })}
        ></video>

        ${observe(telemetryOverlay$.pipe(map((text) => (text ? html`<div class="telemetry-overlay">${text}</div>` : nothing))))}
        ${observe(isEnded$.pipe(map((ended) => (ended ? html`<div class="ended-overlay">Sharing ended by browser or source</div>` : nothing))))}
      </div>

      <div class="meta-row">
        <span class="meta-badge is-accent" title="Track displaySurface">${observe(displaySurface$)}</span>
        <span class="meta-badge" title="Live dimensions and frame rate">${observe(resolutionBadge$)}</span>
        <span class="meta-badge" title="Cursor capture setting">${observe(cursorBadge$)}</span>
        <span class=${observe(audioBadgeClass$)}>${observe(audioBadgeText$)}</span>

        <label class="inline-select" title="Live videoTrack.contentHint">
          <span>Hint</span>
          <select
            .value=${observe(contentHint$)}
            ?disabled=${observe(isEnded$)}
            @change=${(e: Event) => applyContentHintLive(entry, (e.target as HTMLSelectElement).value as ContentHintOption)}
          >
            <option value="">auto</option>
            <option value="detail">detail</option>
            <option value="text">text</option>
            <option value="motion">motion</option>
          </select>
        </label>
      </div>

      <div class="control-row">
        <span class="row-label">Transform</span>
        <div class="btn-group">
          <button
            class=${observe(flipHActive$.pipe(map((on) => (on ? "is-active" : ""))))}
            @click=${() => {
              const t = state$.value.transform;
              patchSurfaceState(entry, { transform: { ...t, flipH: !t.flipH } });
            }}
          >
            Flip H
          </button>
          <button
            class=${observe(flipVActive$.pipe(map((on) => (on ? "is-active" : ""))))}
            @click=${() => {
              const t = state$.value.transform;
              patchSurfaceState(entry, { transform: { ...t, flipV: !t.flipV } });
            }}
          >
            Flip V
          </button>
          <button
            @click=${() => {
              const t = state$.value.transform;
              patchSurfaceState(entry, { transform: { ...t, rotate: rotateClockwise(t.rotate) } });
            }}
          >
            ${observe(rotateLabel$)}
          </button>
          <button ?disabled=${observe(transformResetDisabled$)} @click=${() => patchSurfaceState(entry, { transform: { ...IDENTITY_TRANSFORM } })}>
            Reset
          </button>
        </div>

        <label class="inline-select" title="Raw keeps full native clarity + ffmpeg filter metadata; Baked composites onto canvas">
          <span>Record</span>
          <select
            .value=${observe(transformMode$)}
            ?disabled=${observe(disableRecordMode$)}
            @change=${(e: Event) => patchSurfaceState(entry, { transformMode: (e.target as HTMLSelectElement).value as TransformRecordMode })}
          >
            <option value="raw">Raw (native + metadata)</option>
            <option value="baked">Baked (canvas)</option>
          </select>
        </label>
      </div>

      <div class="subtle-line">${observe(transformSummary$)}</div>

      ${observe(
        hasAudio$.pipe(
          map((hasAudio) =>
            hasAudio
              ? html`
                  <div class="control-row">
                    <span class="row-label">Audio Track</span>
                    <select
                      class="audio-mode-select"
                      .value=${observe(audioMode$)}
                      ?disabled=${observe(disableRecordMode$)}
                      @change=${(e: Event) => patchSurfaceState(entry, { audioMode: (e.target as HTMLSelectElement).value as SurfaceAudioMode })}
                    >
                      <option value="muxed">Muxed (Video + Audio in 1 file)</option>
                      <option value="split">Split (Separate Video &amp; Audio files)</option>
                      <option value="video-only">Video Only (Drop Audio)</option>
                    </select>
                  </div>
                `
              : nothing,
          ),
        ),
      )}

      <div class="control-row">
        <span class="row-label">Controller</span>
        <div class="btn-group">
          <span class="zoom-readout" title="Live CaptureController.zoomLevel">${observe(zoomReadout$)}</span>
          <button ?disabled=${observe(zoomButtonsDisabled$)} @click=${() => void runControllerZoomAction(entry, "decrease")}>Zoom -</button>
          <button ?disabled=${observe(zoomButtonsDisabled$)} @click=${() => void runControllerZoomAction(entry, "reset")}>Reset Zoom</button>
          <button ?disabled=${observe(zoomButtonsDisabled$)} @click=${() => void runControllerZoomAction(entry, "increase")}>Zoom +</button>
          <button
            class=${observe(wheelButtonClass$)}
            ?disabled=${observe(wheelButtonDisabled$)}
            @click=${() => void toggleControllerWheelForward(entry, videoEl$.value)}
            title="Forward mouse wheel scroll events from this preview video to the captured tab"
          >
            ${observe(wheelButtonLabel$)}
          </button>
        </div>
      </div>

      <div class="subtle-line">Focus: ${observe(focusBehaviorText$)} · ${observe(controllerNote$)}</div>

      <div class="control-row">
        <span class="row-label">Region / Elem</span>
        <div class="btn-group">
          <button
            class=${observe(regionMode$.pipe(map((m) => (m === "cropped" ? "is-active" : ""))))}
            ?disabled=${observe(canCrop$.pipe(map((ok) => !ok)))}
            @click=${() => void applyRegionOrElementCapture(entry, "crop", props.getRegionTargetElement())}
            title="Apply CropTarget.fromElement(labTarget) via videoTrack.cropTo()"
          >
            Crop to Lab
          </button>
          <button
            class=${observe(regionMode$.pipe(map((m) => (m === "restricted" ? "is-active" : ""))))}
            ?disabled=${observe(canRestrict$.pipe(map((ok) => !ok)))}
            @click=${() => void applyRegionOrElementCapture(entry, "restrict", props.getRegionTargetElement())}
            title="Apply RestrictionTarget.fromElement(labTarget) via videoTrack.restrictTo()"
          >
            Restrict to Lab
          </button>
          <button ?disabled=${observe(canClearRegion$.pipe(map((ok) => !ok)))} @click=${() => void applyRegionOrElementCapture(entry, "clear", null)}>
            Clear
          </button>
        </div>
        ${observe(regionStatus$.pipe(map((text) => (text ? html`<span class="region-note">${text}</span>` : nothing))))}
      </div>

      ${observe(lastError$.pipe(map((err) => (err ? html`<div class="card-error" role="alert">${err}</div>` : nothing))))}

      <details class="inspector" @toggle=${(e: Event) => inspectorOpen$.next((e.target as HTMLDetailsElement).open)}>
        <summary>Inspect <code>getSettings()</code> &amp; <code>getCapabilities()</code></summary>
        <pre>${observe(inspectorJson$)}</pre>
      </details>
    </article>
  `;

  return withEffect(template, videoAttachEffect$, trackEndedEffect$, controllerZoomEffect$, telemetryPollEffect$);
});
