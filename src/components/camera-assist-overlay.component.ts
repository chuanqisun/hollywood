import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, EMPTY, combineLatest, distinctUntilChanged, interval, map, switchMap, tap, type Observable } from "rxjs";
import { parseCameraCapabilities, type CameraControlKey } from "../core/camera-constraints";
import {
  FULL_NORMALIZED_RECT,
  HIGHLIGHT_CLIP_LUMA,
  OVEREXPOSED_MEAN_LUMA,
  SHADOW_CLIP_LUMA,
  UNDEREXPOSED_MEAN_LUMA,
  analyzeFrameRegion,
  computeSampleDimensions,
  computeSliderTicks,
  computeVisibleVideoRect,
  createFocusMarkerTracker,
  createReticleFromDrag,
  formatExposureValue,
  formatFocusValue,
  mapStageRectToVideoRect,
  moveReticle,
  pickAutoModeOption,
  pushSharpnessSample,
  rangeValueToVerticalRatio,
  recordFocusSliderAdjustment,
  resizeReticle,
  verticalPositionToRangeValue,
  type FocusMarkerTracker,
  type HistogramMetrics,
  type NormalizedRect,
  type SharpnessSample,
} from "../core/camera-metering";
import type { CameraSourceState, RangeSpec, SourceEntry } from "../core/types";
import { refreshCameraTrackSettings } from "../media/media-sources";
import { component, observe, withEffect } from "../ui-kit";
import "./camera-assist-overlay.component.css";

const SAMPLE_MAX_DIM = 160;
const HISTORY_LIMIT = 60;

export interface CameraAssistOverlayProps {
  readonly entry: SourceEntry;
  readonly getVideoElement: () => HTMLVideoElement | null;
  readonly getStageElement: () => HTMLDivElement | null;
  readonly isHovered$: Observable<boolean>;
  readonly previewPaused$: Observable<boolean>;
  readonly onApplyControl: (key: CameraControlKey, value: string | number | boolean) => void;
}

interface MeterDisplayState {
  readonly sharpness: number;
  readonly peakSharpness: number;
  readonly histogram: HistogramMetrics | null;
}

const EMPTY_METER: MeterDisplayState = {
  sharpness: 0,
  peakSharpness: 0,
  histogram: null,
};

export const CameraAssistOverlay = component((props: CameraAssistOverlayProps) => {
  const sharpnessCanvasRef = createRef<HTMLCanvasElement>();
  const histogramCanvasRef = createRef<HTMLCanvasElement>();
  const reticleLayerRef = createRef<HTMLDivElement>();

  const state$ = props.entry.state$ as Observable<CameraSourceState>;
  const reticle$ = new BehaviorSubject<NormalizedRect | null>(null);
  const draftReticle$ = new BehaviorSubject<NormalizedRect | null>(null);
  const isInteracting$ = new BehaviorSubject<boolean>(false);
  const meter$ = new BehaviorSubject<MeterDisplayState>(EMPTY_METER);

  let history: readonly SharpnessSample[] = [];
  let focusTracker: FocusMarkerTracker = createFocusMarkerTracker();
  let peakSharpness = 0;

  // Offscreen sampling canvas reused across frames (allocated lazily on first sample)
  let sampleCanvas: HTMLCanvasElement | null = null;
  let sampleCtx: CanvasRenderingContext2D | null = null;

  const resetPeak = (): void => {
    peakSharpness = 0;
    history = [];
    focusTracker = createFocusMarkerTracker();
    meter$.next({ ...meter$.value, peakSharpness: 0 });
    drawSharpnessGraph(sharpnessCanvasRef.value, history, 0);
  };

  const isVisible$ = combineLatest([props.isHovered$, isInteracting$, props.previewPaused$]).pipe(
    map(([hovered, interacting, paused]) => !paused && (hovered || interacting)),
    distinctUntilChanged(),
  );

  const parsedCaps$ = state$.pipe(
    map((s) => s.rawCapabilities),
    distinctUntilChanged(),
    map((raw) => {
      const all = parseCameraCapabilities(raw);
      const byKey = new Map(all.map((item) => [item.descriptor.key, item]));
      const focusMode = byKey.get("focusMode");
      const focusDistance = byKey.get("focusDistance");
      const exposureMode = byKey.get("exposureMode");
      const exposureTime = byKey.get("exposureTime");
      const exposureComp = byKey.get("exposureCompensation");

      const expControlKey: "exposureTime" | "exposureCompensation" | null = exposureTime?.supported
        ? "exposureTime"
        : exposureComp?.supported
          ? "exposureCompensation"
          : null;
      const expRange: RangeSpec | null =
        expControlKey === "exposureTime" ? (exposureTime?.range ?? null) : expControlKey === "exposureCompensation" ? (exposureComp?.range ?? null) : null;

      return {
        focusModeOptions: focusMode?.supported ? focusMode.options : undefined,
        canToggleFocus: Boolean(focusMode?.supported && focusMode.options?.includes("manual")),
        focusRange: focusDistance?.supported ? (focusDistance.range ?? null) : null,
        focusTicks: focusDistance?.supported && focusDistance.range ? computeSliderTicks(focusDistance.range, 48) : [],

        exposureModeOptions: exposureMode?.supported ? exposureMode.options : undefined,
        canToggleExposure: Boolean(exposureMode?.supported && exposureMode.options?.includes("manual")),
        expControlKey,
        expRange,
        expTicks: expRange ? computeSliderTicks(expRange, 48) : [],
      };
    }),
  );

  const getCurrentVisibleVideoRect = (): NormalizedRect => {
    const video = props.getVideoElement();
    const stage = props.getStageElement();
    if (!video || !stage || video.videoWidth <= 0 || video.videoHeight <= 0 || stage.clientWidth <= 0 || stage.clientHeight <= 0) {
      return FULL_NORMALIZED_RECT;
    }
    const camState = props.entry.state$.value as CameraSourceState;
    return computeVisibleVideoRect(stage.clientWidth, stage.clientHeight, video.videoWidth, video.videoHeight, camState.transform.rotation);
  };

  // Sample live video pixels at ~12.5 Hz ONLY while overlay is visible
  const samplingEffect$ = isVisible$.pipe(
    switchMap((visible) => (visible ? interval(80) : EMPTY)),
    tap(() => {
      const video = props.getVideoElement();
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;

      const camState = props.entry.state$.value as CameraSourceState;
      const sampleDims = computeSampleDimensions(video.videoWidth, video.videoHeight, camState.transform.rotation, SAMPLE_MAX_DIM);

      if (!sampleCanvas) {
        sampleCanvas = document.createElement("canvas");
        sampleCanvas.width = sampleDims.width;
        sampleCanvas.height = sampleDims.height;
        sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
      } else if (sampleCanvas.width !== sampleDims.width || sampleCanvas.height !== sampleDims.height) {
        sampleCanvas.width = sampleDims.width;
        sampleCanvas.height = sampleDims.height;
      }
      if (!sampleCtx) return;

      const stage = props.getStageElement();
      const stageW = stage?.clientWidth || sampleDims.width;
      const stageH = stage?.clientHeight || sampleDims.height;

      drawVideoToSampleCanvas(sampleCtx, video, sampleDims.width, sampleDims.height, camState);
      const imgData = sampleCtx.getImageData(0, 0, sampleDims.width, sampleDims.height);

      const visibleVideoRect = computeVisibleVideoRect(stageW, stageH, video.videoWidth, video.videoHeight, camState.transform.rotation);
      const activeStageRect = draftReticle$.value ?? reticle$.value;
      const videoRoi = mapStageRectToVideoRect(activeStageRect, visibleVideoRect);
      const snapshot = analyzeFrameRegion(imgData.data, sampleDims.width, sampleDims.height, videoRoi, 64);

      if (snapshot.sharpness > peakSharpness) {
        peakSharpness = snapshot.sharpness;
      }
      const nextTimeline = pushSharpnessSample(history, snapshot.sharpness, focusTracker, HISTORY_LIMIT);
      history = nextTimeline.history;
      focusTracker = nextTimeline.tracker;

      meter$.next({
        sharpness: snapshot.sharpness,
        peakSharpness,
        histogram: snapshot.histogram,
      });

      drawSharpnessGraph(sharpnessCanvasRef.value, history, peakSharpness);
      drawHistogramGraph(histogramCanvasRef.value, snapshot.histogram);
    }),
  );

  // Periodically refresh track settings while visible so auto-mode readouts stay current
  const settingsRefreshEffect$ = isVisible$.pipe(
    switchMap((visible) => (visible ? interval(600) : EMPTY)),
    tap(() => refreshCameraTrackSettings(props.entry)),
  );

  // Bind vertical slider drag + wheel
  const bindSliderPointerDown = (event: PointerEvent, range: RangeSpec, controlKey: "focusDistance" | "exposureTime" | "exposureCompensation"): void => {
    event.preventDefault();
    event.stopPropagation();
    const trackEl = event.currentTarget as HTMLElement;
    trackEl.setPointerCapture(event.pointerId);
    isInteracting$.next(true);
    let gestureMarked = false;

    const applyAtClientY = (clientY: number) => {
      const rect = trackEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      const normY = (clientY - rect.top) / rect.height;
      const value = verticalPositionToRangeValue(normY, range);
      if (controlKey === "focusDistance") {
        const currentFocus = (props.entry.state$.value as CameraSourceState).controls.focusDistance;
        const result = recordFocusSliderAdjustment(focusTracker, currentFocus, value, performance.now(), {
          isNewGesture: !gestureMarked,
        });
        focusTracker = result.tracker;
        if (result.changed) gestureMarked = true;
      }
      props.onApplyControl(controlKey, value);
    };

    applyAtClientY(event.clientY);

    const onMove = (ev: PointerEvent) => applyAtClientY(ev.clientY);
    const onUp = () => {
      trackEl.removeEventListener("pointermove", onMove);
      trackEl.removeEventListener("pointerup", onUp);
      trackEl.removeEventListener("pointercancel", onUp);
      isInteracting$.next(false);
    };

    trackEl.addEventListener("pointermove", onMove);
    trackEl.addEventListener("pointerup", onUp);
    trackEl.addEventListener("pointercancel", onUp);
  };

  const handleSliderWheel = (
    event: WheelEvent,
    range: RangeSpec,
    currentVal: number | undefined,
    controlKey: "focusDistance" | "exposureTime" | "exposureCompensation",
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    const dir = event.deltaY < 0 ? 1 : -1;
    const base = typeof currentVal === "number" ? currentVal : range.min;
    const stepSize = range.step > 0 ? range.step : (range.max - range.min) / 50;
    const multiplier = event.shiftKey ? 5 : 1;
    const next = Math.min(range.max, Math.max(range.min, base + dir * stepSize * multiplier));
    if (controlKey === "focusDistance") {
      const currentFocus = (props.entry.state$.value as CameraSourceState).controls.focusDistance;
      focusTracker = recordFocusSliderAdjustment(focusTracker, currentFocus, next, performance.now()).tracker;
    }
    props.onApplyControl(controlKey, next);
  };

  // Interactive reticle: click-drag to create
  const handleStagePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const layer = reticleLayerRef.value;
    if (!layer) return;
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    isInteracting$.next(true);

    const bounds = layer.getBoundingClientRect();
    const videoBounds = getCurrentVisibleVideoRect();
    const startX = (event.clientX - bounds.left) / Math.max(1, bounds.width);
    const startY = (event.clientY - bounds.top) / Math.max(1, bounds.height);

    const onMove = (ev: PointerEvent) => {
      const curX = (ev.clientX - bounds.left) / Math.max(1, bounds.width);
      const curY = (ev.clientY - bounds.top) / Math.max(1, bounds.height);
      draftReticle$.next(createReticleFromDrag(startX, startY, curX, curY, videoBounds));
    };

    const onUp = (ev: PointerEvent) => {
      layer.removeEventListener("pointermove", onMove);
      layer.removeEventListener("pointerup", onUp);
      layer.removeEventListener("pointercancel", onUp);
      const endX = (ev.clientX - bounds.left) / Math.max(1, bounds.width);
      const endY = (ev.clientY - bounds.top) / Math.max(1, bounds.height);
      const finalized = createReticleFromDrag(startX, startY, endX, endY, videoBounds);
      draftReticle$.next(null);
      if (finalized) {
        reticle$.next(finalized);
        resetPeak();
      }
      isInteracting$.next(false);
    };

    layer.addEventListener("pointermove", onMove);
    layer.addEventListener("pointerup", onUp);
    layer.addEventListener("pointercancel", onUp);
  };

  // Move existing reticle
  const handleReticleMoveDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const current = reticle$.value;
    const layer = reticleLayerRef.value;
    if (!current || !layer) return;

    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    isInteracting$.next(true);

    const bounds = layer.getBoundingClientRect();
    const videoBounds = getCurrentVisibleVideoRect();
    const originX = event.clientX;
    const originY = event.clientY;
    const startRect = current;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - originX) / Math.max(1, bounds.width);
      const dy = (ev.clientY - originY) / Math.max(1, bounds.height);
      reticle$.next(moveReticle(startRect, dx, dy, videoBounds));
    };

    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      resetPeak();
      isInteracting$.next(false);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  // Resize existing reticle from bottom-right corner
  const handleReticleResizeDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const current = reticle$.value;
    const layer = reticleLayerRef.value;
    if (!current || !layer) return;

    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    isInteracting$.next(true);

    const bounds = layer.getBoundingClientRect();
    const videoBounds = getCurrentVisibleVideoRect();
    const startRect = current;

    const onMove = (ev: PointerEvent) => {
      const nextRight = (ev.clientX - bounds.left) / Math.max(1, bounds.width);
      const nextBottom = (ev.clientY - bounds.top) / Math.max(1, bounds.height);
      reticle$.next(resizeReticle(startRect, nextRight, nextBottom, videoBounds));
    };

    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      resetPeak();
      isInteracting$.next(false);
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const handleCloseReticle = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    reticle$.next(null);
    draftReticle$.next(null);
    resetPeak();
  };

  const focusRailView$ = combineLatest([
    parsedCaps$,
    state$.pipe(
      map((s) => ({ focusMode: s.controls.focusMode, focusDistance: s.controls.focusDistance })),
      distinctUntilChanged((a, b) => a.focusMode === b.focusMode && a.focusDistance === b.focusDistance),
    ),
  ]).pipe(
    map(([caps, ctrl]) => {
      if (!caps.focusRange && !caps.canToggleFocus) return nothing;
      const focusManual = ctrl.focusMode === "manual";
      const focusRatio = caps.focusRange && typeof ctrl.focusDistance === "number" ? rangeValueToVerticalRatio(ctrl.focusDistance, caps.focusRange) : 0;

      const toggleFocusMode = () => {
        if (!caps.canToggleFocus) return;
        const next = focusManual ? pickAutoModeOption(caps.focusModeOptions) : "manual";
        props.onApplyControl("focusMode", next);
      };

      return html`
        <div class="side-slider is-left" @pointerdown=${(e: Event) => e.stopPropagation()}>
          <div class=${focusManual ? "slider-rail is-manual" : "slider-rail"}>
            <button
              type="button"
              class=${focusManual ? "mode-btn is-manual" : "mode-btn"}
              ?disabled=${!caps.canToggleFocus}
              title=${focusManual ? "Manual Focus active — click to switch to Auto Focus" : "Auto Focus active — click to switch to Manual Focus"}
              @click=${toggleFocusMode}
            >
              ${focusManual ? html`<abbr title="Manual Focus">MF</abbr>` : html`<abbr title="Auto Focus">AF</abbr>`}
            </button>

            ${
              caps.focusRange
                ? html`
                    <div
                      class="rail-track"
                      title="Drag vertically or scroll wheel to adjust Focus Distance (${caps.focusRange.min}–${caps.focusRange.max}, step ${caps.focusRange.step})"
                      @pointerdown=${(e: PointerEvent) => bindSliderPointerDown(e, caps.focusRange!, "focusDistance")}
                      @wheel=${(e: WheelEvent) => handleSliderWheel(e, caps.focusRange!, ctrl.focusDistance, "focusDistance")}
                    >
                      <div class="rail-fill" style=${`height: ${focusRatio * 100}%`}></div>
                      <div class="rail-ticks">
                        ${caps.focusTicks.map(
                          (tick) => html`<span class=${tick.major ? "tick is-major" : "tick"} style=${`bottom: ${tick.ratio * 100}%`}></span>`,
                        )}
                      </div>
                      <div class="rail-thumb" style=${`bottom: ${focusRatio * 100}%`}></div>
                    </div>
                  `
                : html`<div class="rail-track is-disabled"><span class="mono muted">N/A</span></div>`
            }

            <span class="rail-readout mono" title="Current Focus Distance">
              <abbr title="Focus Distance">FOC</abbr> ${formatFocusValue(ctrl.focusDistance)}
            </span>
          </div>
        </div>
      `;
    }),
  );

  const exposureRailView$ = combineLatest([
    parsedCaps$,
    state$.pipe(
      map((s) => ({
        exposureMode: s.controls.exposureMode,
        exposureTime: s.controls.exposureTime,
        exposureCompensation: s.controls.exposureCompensation,
      })),
      distinctUntilChanged(
        (a, b) => a.exposureMode === b.exposureMode && a.exposureTime === b.exposureTime && a.exposureCompensation === b.exposureCompensation,
      ),
    ),
  ]).pipe(
    map(([caps, ctrl]) => {
      if (!caps.expRange && !caps.canToggleExposure) return nothing;
      const exposureManual = ctrl.exposureMode === "manual";
      const expVal = caps.expControlKey === "exposureTime" ? ctrl.exposureTime : ctrl.exposureCompensation;
      const expRatio = caps.expRange && typeof expVal === "number" ? rangeValueToVerticalRatio(expVal, caps.expRange) : 0;

      const toggleExposureMode = () => {
        if (!caps.canToggleExposure) return;
        const next = exposureManual ? pickAutoModeOption(caps.exposureModeOptions) : "manual";
        props.onApplyControl("exposureMode", next);
      };

      return html`
        <div class="side-slider is-right" @pointerdown=${(e: Event) => e.stopPropagation()}>
          <div class=${exposureManual ? "slider-rail is-manual" : "slider-rail"}>
            <button
              type="button"
              class=${exposureManual ? "mode-btn is-manual" : "mode-btn"}
              ?disabled=${!caps.canToggleExposure}
              title=${
                exposureManual ? "Manual Exposure active — click to switch to Auto Exposure" : "Auto Exposure active — click to switch to Manual Exposure"
              }
              @click=${toggleExposureMode}
            >
              ${exposureManual ? html`<abbr title="Manual Exposure">ME</abbr>` : html`<abbr title="Auto Exposure">AE</abbr>`}
            </button>

            ${
              caps.expRange && caps.expControlKey
                ? html`
                    <div
                      class="rail-track"
                      title="Drag vertically or scroll wheel to adjust Exposure (${caps.expRange.min}–${caps.expRange.max}, step ${caps.expRange.step})"
                      @pointerdown=${(e: PointerEvent) => bindSliderPointerDown(e, caps.expRange!, caps.expControlKey!)}
                      @wheel=${(e: WheelEvent) => handleSliderWheel(e, caps.expRange!, expVal, caps.expControlKey!)}
                    >
                      <div class="rail-fill" style=${`height: ${expRatio * 100}%`}></div>
                      <div class="rail-ticks is-right">
                        ${caps.expTicks.map(
                          (tick) => html`<span class=${tick.major ? "tick is-major" : "tick"} style=${`bottom: ${tick.ratio * 100}%`}></span>`,
                        )}
                      </div>
                      <div class="rail-thumb" style=${`bottom: ${expRatio * 100}%`}></div>
                    </div>
                  `
                : html`<div class="rail-track is-disabled"><span class="mono muted">N/A</span></div>`
            }

            <span class="rail-readout mono" title="Current Exposure setting">
              <abbr title="Exposure">EXP</abbr> ${caps.expControlKey ? formatExposureValue(caps.expControlKey, expVal) : "—"}
            </span>
          </div>
        </div>
      `;
    }),
  );

  const reticleView$ = combineLatest([reticle$, draftReticle$]).pipe(
    map(([rect, draft]) => {
      const shown = draft ?? rect;
      if (!shown) return nothing;
      const isDraft = draft !== null;
      const style = `left: ${shown.x * 100}%; top: ${shown.y * 100}%; width: ${shown.width * 100}%; height: ${shown.height * 100}%;`;

      return html`
        <div
          class=${isDraft ? "reticle-box is-draft" : "reticle-box"}
          style=${style}
          title="Drag inside to move measuring area"
          @pointerdown=${handleReticleMoveDown}
        >
          <span class="reticle-cross"></span>
          ${
            !isDraft
              ? html`
                  <button
                    type="button"
                    class="reticle-close"
                    title="Close measuring reticle (revert to full frame)"
                    @pointerdown=${(e: Event) => e.stopPropagation()}
                    @click=${handleCloseReticle}
                  >
                    ×
                  </button>
                  <span class="reticle-resize" title="Drag to resize measuring area" @pointerdown=${handleReticleResizeDown}></span>
                `
              : nothing
          }
        </div>
      `;
    }),
  );

  const sharpnessHeader$ = meter$.pipe(
    map((m) => ({ s: m.sharpness, p: m.peakSharpness })),
    distinctUntilChanged((a, b) => a.s === b.s && a.p === b.p),
    map(
      ({ s, p }) => html`
        <span><abbr title="Sharpness score (edge contrast inside measuring area)">SHP</abbr> <strong class="shp-val">${s}</strong></span>
        <button
          type="button"
          class="pk-btn mono"
          title="Peak sharpness measured (click to reset peak)"
          @pointerdown=${(e: Event) => e.stopPropagation()}
          @click=${resetPeak}
        >
          <abbr title="Peak sharpness">PK</abbr> ${p}
        </button>
      `,
    ),
  );

  const exposureHeader$ = combineLatest([meter$, reticle$]).pipe(
    map(([m, rect]) => {
      const h = m.histogram;
      const lum = h ? Math.round(h.meanLumaPercent) : 0;
      const med = h ? Math.round(h.medianLumaPercent) : 0;
      const p90 = h ? Math.round(h.p90LumaPercent) : 0;
      const status = h?.exposureStatus ?? "ok";
      const shadowPct = h ? h.shadowClipPercent.toFixed(1) : "0.0";
      const highlightPct = h ? h.highlightClipPercent.toFixed(1) : "0.0";
      const detail = `mean ${lum}%, median ${med}%, 90th pct ${p90}%, highlights ${highlightPct}%, shadows ${shadowPct}%`;

      const statusBadge =
        status === "both"
          ? html`
              <abbr class="flag-under" title=${`High contrast: crushed shadows & blown highlights (${detail})`}>UNDER</abbr>
              <abbr class="flag-over" title=${`High contrast: crushed shadows & blown highlights (${detail})`}>OVER</abbr>
            `
          : status === "under"
            ? html`<abbr class="flag-under" title=${`Underexposed (${detail})`}>UNDER</abbr>`
            : status === "over"
              ? html`<abbr class="flag-over" title=${`Overexposed (${detail})`}>OVER</abbr>`
              : html`<span class="flag-ok" title=${`Balanced exposure (${detail})`}>OK</span>`;

      return html`
        <span><abbr title="Average luminance percentage (0% black to 100% white)">LUM</abbr> ${lum}%</span>
        <span class="meter-flags">
          ${statusBadge}
          <abbr title=${rect ? "Region of Interest: measuring inside reticle" : "Measuring full frame — drag on preview to draw a reticle"}>
            ${rect ? "ROI" : "FULL"}
          </abbr>
        </span>
      `;
    }),
  );

  const template = html`
    <div class="camera-assist-overlay" ?hidden=${observe(isVisible$.pipe(map((v) => !v)))}>
      <div
        class="reticle-layer"
        ${ref(reticleLayerRef)}
        title="Click and drag to draw a sharpness/exposure measuring reticle"
        @pointerdown=${handleStagePointerDown}
      >
        ${observe(reticleView$)}
      </div>

      ${observe(focusRailView$)} ${observe(exposureRailView$)}

      <div class="meter-box is-top-left" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="meter-head mono">${observe(sharpnessHeader$)}</div>
        <canvas ${ref(sharpnessCanvasRef)} width="144" height="34"></canvas>
      </div>

      <div class="meter-box is-top-right" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="meter-head mono">${observe(exposureHeader$)}</div>
        <canvas ${ref(histogramCanvasRef)} width="144" height="38"></canvas>
      </div>
    </div>
  `;

  return withEffect(template, samplingEffect$, settingsRefreshEffect$);
});

function drawVideoToSampleCanvas(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, sampleW: number, sampleH: number, state: CameraSourceState): void {
  const { rotation, flipH, flipV } = state.transform;
  const isQuarterTurn = rotation === 90 || rotation === 270;
  const drawW = isQuarterTurn ? sampleH : sampleW;
  const drawH = isQuarterTurn ? sampleW : sampleH;

  ctx.save();
  ctx.clearRect(0, 0, sampleW, sampleH);
  ctx.translate(sampleW / 2, sampleH / 2);
  if (rotation !== 0) {
    ctx.rotate((rotation * Math.PI) / 180);
  }
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(video, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawSharpnessGraph(canvas: HTMLCanvasElement | undefined, history: readonly SharpnessSample[], peak: number): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (history.length === 0) return;
  let maxVal = Math.max(1, peak);
  for (let i = 0; i < history.length; i += 1) {
    if (history[i].sharpness > maxVal) maxVal = history[i].sharpness;
  }

  const xForIndex = (i: number): number =>
    history.length === 1 ? w : (i / (HISTORY_LIMIT - 1)) * w + ((HISTORY_LIMIT - history.length) / (HISTORY_LIMIT - 1)) * w;

  // Subtle vertical divider lines marking where focus slider adjustments began
  for (let i = 0; i < history.length; i += 1) {
    if (!history[i].focusMarker) continue;
    const x = Math.min(w - 0.5, Math.max(0.5, Math.floor(xForIndex(i)) + 0.5));
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 3);
    ctx.stroke();
  }

  // Peak dashed line
  if (peak > 0) {
    const py = Math.max(2, h - (peak / maxVal) * (h - 4) - 2);
    ctx.strokeStyle = "rgba(74, 222, 128, 0.35)";
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(w, py);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Rolling curve + subtle fill
  ctx.beginPath();
  for (let i = 0; i < history.length; i += 1) {
    const x = xForIndex(i);
    const y = h - (history[i].sharpness / maxVal) * (h - 4) - 2;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "#4ade80";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  const lastX = w;
  const firstX = xForIndex(0);
  ctx.lineTo(lastX, h);
  ctx.lineTo(firstX, h);
  ctx.closePath();
  ctx.fillStyle = "rgba(74, 222, 128, 0.16)";
  ctx.fill();
}

function drawHistogramGraph(canvas: HTMLCanvasElement | undefined, histogram: HistogramMetrics): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Subtle exposure zone guides (under zone, bright highlight zone, and clip ceiling)
  const underX = Math.round((UNDEREXPOSED_MEAN_LUMA / 100) * w);
  const overX = Math.round((OVEREXPOSED_MEAN_LUMA / 100) * w);
  const clipX = Math.round((HIGHLIGHT_CLIP_LUMA / 256) * w);
  ctx.fillStyle = "rgba(96, 165, 250, 0.08)";
  ctx.fillRect(0, 0, underX, h);
  ctx.fillStyle = "rgba(248, 113, 113, 0.06)";
  ctx.fillRect(overX, 0, w - overX, h);
  ctx.fillStyle = "rgba(248, 113, 113, 0.12)";
  ctx.fillRect(clipX, 0, w - clipX, h);

  const count = histogram.normalizedBins.length;
  const barW = w / count;
  const shadowEndBin = Math.floor((SHADOW_CLIP_LUMA / 256) * count);
  const highlightStartBin = Math.floor((HIGHLIGHT_CLIP_LUMA / 256) * count);
  const highlightShadowBars = histogram.isShadowClipped || histogram.exposureStatus === "under" || histogram.exposureStatus === "both";
  const highlightOverBars = histogram.isHighlightClipped || histogram.exposureStatus === "over" || histogram.exposureStatus === "both";

  for (let i = 0; i < count; i += 1) {
    const bh = Math.round(histogram.normalizedBins[i] * (h - 3));
    if (bh <= 0) continue;
    if (i <= shadowEndBin && highlightShadowBars) {
      ctx.fillStyle = "#60a5fa";
    } else if (i >= highlightStartBin && highlightOverBars) {
      ctx.fillStyle = "#f87171";
    } else {
      ctx.fillStyle = "rgba(228, 228, 231, 0.85)";
    }
    ctx.fillRect(Math.floor(i * barW), h - bh, Math.max(1, Math.ceil(barW)), bh);
  }

  // Mean luminance marker line
  const meanX = Math.min(w - 1, Math.max(0, Math.round((histogram.meanLumaPercent / 100) * w)));
  ctx.fillStyle =
    histogram.exposureStatus === "over"
      ? "#f87171"
      : histogram.exposureStatus === "under"
        ? "#60a5fa"
        : histogram.exposureStatus === "both"
          ? "#fbbf24"
          : "#4ade80";
  ctx.fillRect(meanX, 0, 1, h);
}
