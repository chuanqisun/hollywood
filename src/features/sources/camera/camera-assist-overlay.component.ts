import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, EMPTY, combineLatest, distinctUntilChanged, interval, map, switchMap, tap, type Observable } from "rxjs";
import type { RangeSpec } from "../../../shared/media-types";
import { select } from "../../../shared/rx";
import { component, observe, withEffect } from "../../../ui-kit";
import type { CameraSourceHandle, CameraSourceState } from "../types";
import { parseCameraCapabilities } from "./camera-constraints";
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
  type SliderTick,
} from "./camera-metering";
import "./camera-assist-overlay.component.css";

const SAMPLE_MAX_DIM = 160;
const HISTORY_LIMIT = 60;

export interface CameraAssistOverlayProps {
  readonly source: CameraSourceHandle;
  readonly getVideoElement: () => HTMLVideoElement | null;
  readonly getStageElement: () => HTMLDivElement | null;
  readonly isHovered$: Observable<boolean>;
  readonly previewPaused$: Observable<boolean>;
}

interface MeterDisplayState {
  readonly sharpness: number;
  readonly peakSharpness: number;
  readonly histogram: HistogramMetrics | null;
}

const EMPTY_METER: MeterDisplayState = { sharpness: 0, peakSharpness: 0, histogram: null };

export const CameraAssistOverlay = component((props: CameraAssistOverlayProps) => {
  const sharpnessCanvasRef = createRef<HTMLCanvasElement>();
  const histogramCanvasRef = createRef<HTMLCanvasElement>();
  const reticleLayerRef = createRef<HTMLDivElement>();

  const { source } = props;
  const reticle$ = new BehaviorSubject<NormalizedRect | null>(null);
  const draftReticle$ = new BehaviorSubject<NormalizedRect | null>(null);
  const isInteracting$ = new BehaviorSubject(false);
  const meter$ = new BehaviorSubject<MeterDisplayState>(EMPTY_METER);

  let history: readonly SharpnessSample[] = [];
  let focusTracker: FocusMarkerTracker = createFocusMarkerTracker();
  let peakSharpness = 0;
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

  const parsedCaps$ = select(source.state$, (s) => s.rawCapabilities).pipe(
    map((raw) => {
      const byKey = new Map(parseCameraCapabilities(raw).map((item) => [item.descriptor.key, item]));
      const focusMode = byKey.get("focusMode");
      const focusDistance = byKey.get("focusDistance");
      const exposureMode = byKey.get("exposureMode");
      const exposureTime = byKey.get("exposureTime");
      const exposureComp = byKey.get("exposureCompensation");

      const expKey: "exposureTime" | "exposureCompensation" | null = exposureTime?.supported
        ? "exposureTime"
        : exposureComp?.supported
          ? "exposureCompensation"
          : null;
      const expRange = expKey === "exposureTime" ? (exposureTime?.range ?? null) : expKey === "exposureCompensation" ? (exposureComp?.range ?? null) : null;

      return {
        focusModeOptions: focusMode?.supported ? focusMode.options : undefined,
        canToggleFocus: Boolean(focusMode?.supported && focusMode.options?.includes("manual")),
        focusRange: focusDistance?.supported ? (focusDistance.range ?? null) : null,
        focusTicks: focusDistance?.supported && focusDistance.range ? computeSliderTicks(focusDistance.range, 48) : [],
        exposureModeOptions: exposureMode?.supported ? exposureMode.options : undefined,
        canToggleExposure: Boolean(exposureMode?.supported && exposureMode.options?.includes("manual")),
        expKey,
        expRange,
        expTicks: expRange ? computeSliderTicks(expRange, 48) : [],
      };
    }),
  );

  const getVideoRect = (): NormalizedRect => {
    const video = props.getVideoElement();
    const stage = props.getStageElement();
    if (!video || !stage || video.videoWidth <= 0 || video.videoHeight <= 0 || stage.clientWidth <= 0 || stage.clientHeight <= 0) {
      return FULL_NORMALIZED_RECT;
    }
    return computeVisibleVideoRect(stage.clientWidth, stage.clientHeight, video.videoWidth, video.videoHeight, source.state$.value.transform.rotation);
  };

  const samplingEffect$ = isVisible$.pipe(
    switchMap((visible) => (visible ? interval(80) : EMPTY)),
    tap(() => {
      const video = props.getVideoElement();
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;

      const camState = source.state$.value;
      const dims = computeSampleDimensions(video.videoWidth, video.videoHeight, camState.transform.rotation, SAMPLE_MAX_DIM);
      if (!sampleCanvas) {
        sampleCanvas = document.createElement("canvas");
        sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
      }
      if (sampleCanvas.width !== dims.width || sampleCanvas.height !== dims.height) {
        sampleCanvas.width = dims.width;
        sampleCanvas.height = dims.height;
      }
      if (!sampleCtx) return;

      drawVideoToSampleCanvas(sampleCtx, video, dims.width, dims.height, camState);
      const stage = props.getStageElement();
      const visRect = computeVisibleVideoRect(
        stage?.clientWidth || dims.width,
        stage?.clientHeight || dims.height,
        video.videoWidth,
        video.videoHeight,
        camState.transform.rotation,
      );
      const snapshot = analyzeFrameRegion(
        sampleCtx.getImageData(0, 0, dims.width, dims.height).data,
        dims.width,
        dims.height,
        mapStageRectToVideoRect(draftReticle$.value ?? reticle$.value, visRect),
        64,
      );

      if (snapshot.sharpness > peakSharpness) peakSharpness = snapshot.sharpness;
      ({ history, tracker: focusTracker } = pushSharpnessSample(history, snapshot.sharpness, focusTracker, HISTORY_LIMIT));

      meter$.next({ sharpness: snapshot.sharpness, peakSharpness, histogram: snapshot.histogram });
      drawSharpnessGraph(sharpnessCanvasRef.value, history, peakSharpness);
      drawHistogramGraph(histogramCanvasRef.value, snapshot.histogram);
    }),
  );

  const settingsRefreshEffect$ = isVisible$.pipe(
    switchMap((visible) => (visible ? interval(600) : EMPTY)),
    tap(() => source.refreshTrackSettings()),
  );

  const bindDrag = (target: HTMLElement, pointerId: number, onMove: (ev: PointerEvent) => void, onUp: (ev: PointerEvent) => void): void => {
    target.setPointerCapture(pointerId);
    isInteracting$.next(true);
    const finish = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      onUp(ev);
      isInteracting$.next(false);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
  };

  const applyRailControl = (key: "focusDistance" | "exposureTime" | "exposureCompensation", value: number, isNewGesture?: boolean): boolean => {
    let changed = false;
    if (key === "focusDistance") {
      const res = recordFocusSliderAdjustment(focusTracker, source.state$.value.controls.focusDistance, value, performance.now(), { isNewGesture });
      focusTracker = res.tracker;
      changed = res.changed;
    }
    void source.applyControl(key, value);
    return changed;
  };

  const onSliderDown = (event: PointerEvent, range: RangeSpec, key: "focusDistance" | "exposureTime" | "exposureCompensation") => {
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget as HTMLElement;
    let marked = false;
    const applyY = (y: number) => {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      if (applyRailControl(key, verticalPositionToRangeValue((y - rect.top) / rect.height, range), !marked)) marked = true;
    };
    applyY(event.clientY);
    bindDrag(
      el,
      event.pointerId,
      (ev) => applyY(ev.clientY),
      () => {},
    );
  };

  const onSliderWheel = (
    event: WheelEvent,
    range: RangeSpec,
    currentVal: number | undefined,
    key: "focusDistance" | "exposureTime" | "exposureCompensation",
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const stepSize = range.step > 0 ? range.step : (range.max - range.min) / 50;
    const base = typeof currentVal === "number" ? currentVal : range.min;
    const next = Math.min(range.max, Math.max(range.min, base + (event.deltaY < 0 ? 1 : -1) * stepSize * (event.shiftKey ? 5 : 1)));
    applyRailControl(key, next);
  };

  const renderRail = (cfg: {
    readonly side: "left" | "right";
    readonly label: string;
    readonly manual: boolean;
    readonly canToggle: boolean;
    readonly onToggleMode: () => void;
    readonly controlKey: "focusDistance" | "exposureTime" | "exposureCompensation" | null;
    readonly range: RangeSpec | null;
    readonly ticks: readonly SliderTick[];
    readonly currentVal: number | undefined;
    readonly readout: string;
  }) => {
    const ratio = cfg.range && typeof cfg.currentVal === "number" ? rangeValueToVerticalRatio(cfg.currentVal, cfg.range) : 0;
    return html`
      <div class=${`side-slider is-${cfg.side}`} @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class=${cfg.manual ? "slider-rail is-manual" : "slider-rail"}>
          <button
            type="button"
            class=${cfg.manual ? "mode-btn is-manual" : "mode-btn"}
            ?disabled=${!cfg.canToggle}
            title=${cfg.manual ? `Manual ${cfg.label} — click to switch to Auto` : `Auto ${cfg.label} — click to switch to Manual`}
            @click=${cfg.onToggleMode}
          >
            ${cfg.manual ? "Manual" : "Auto"}
          </button>
          ${
            cfg.range && cfg.controlKey
              ? html`
                  <div
                    class="rail-track"
                    title=${`Drag vertically or scroll wheel to adjust ${cfg.label} (${cfg.range.min}–${cfg.range.max}, step ${cfg.range.step})`}
                    @pointerdown=${(e: PointerEvent) => onSliderDown(e, cfg.range!, cfg.controlKey!)}
                    @wheel=${(e: WheelEvent) => onSliderWheel(e, cfg.range!, cfg.currentVal, cfg.controlKey!)}
                  >
                    <div class="rail-fill" style=${`height: ${ratio * 100}%`}></div>
                    <div class=${cfg.side === "right" ? "rail-ticks is-right" : "rail-ticks"}>
                      ${cfg.ticks.map((t) => html`<span class=${t.major ? "tick is-major" : "tick"} style=${`bottom: ${t.ratio * 100}%`}></span>`)}
                    </div>
                    <div class="rail-thumb" style=${`bottom: ${ratio * 100}%`}></div>
                  </div>
                `
              : html`<div class="rail-track is-disabled"><span class="mono muted">N/A</span></div>`
          }
          <span class="rail-readout mono" title=${cfg.label}>${cfg.readout}</span>
        </div>
      </div>
    `;
  };

  const railsView$ = combineLatest([
    parsedCaps$,
    select(
      source.state$,
      (s) => ({
        fm: s.controls.focusMode,
        fd: s.controls.focusDistance,
        em: s.controls.exposureMode,
        et: s.controls.exposureTime,
        ec: s.controls.exposureCompensation,
      }),
      (a, b) => a.fm === b.fm && a.fd === b.fd && a.em === b.em && a.et === b.et && a.ec === b.ec,
    ),
  ]).pipe(
    map(
      ([caps, ctrl]) => html`
        ${
          caps.focusRange || caps.canToggleFocus
            ? renderRail({
                side: "left",
                label: "focus",
                manual: ctrl.fm === "manual",
                canToggle: caps.canToggleFocus,
                onToggleMode: () => void source.applyControl("focusMode", ctrl.fm === "manual" ? pickAutoModeOption(caps.focusModeOptions) : "manual"),
                controlKey: caps.focusRange ? "focusDistance" : null,
                range: caps.focusRange,
                ticks: caps.focusTicks,
                currentVal: ctrl.fd,
                readout: `Focus ${formatFocusValue(ctrl.fd)}`,
              })
            : nothing
        }
        ${
          caps.expRange || caps.canToggleExposure
            ? renderRail({
                side: "right",
                label: "exposure",
                manual: ctrl.em === "manual",
                canToggle: caps.canToggleExposure,
                onToggleMode: () => void source.applyControl("exposureMode", ctrl.em === "manual" ? pickAutoModeOption(caps.exposureModeOptions) : "manual"),
                controlKey: caps.expKey,
                range: caps.expRange,
                ticks: caps.expTicks,
                currentVal: caps.expKey === "exposureTime" ? ctrl.et : ctrl.ec,
                readout: caps.expKey ? formatExposureValue(caps.expKey, caps.expKey === "exposureTime" ? ctrl.et : ctrl.ec) : "—",
              })
            : nothing
        }
      `,
    ),
  );

  const stageNorm = (ev: PointerEvent, bounds: DOMRect) =>
    [(ev.clientX - bounds.left) / Math.max(1, bounds.width), (ev.clientY - bounds.top) / Math.max(1, bounds.height)] as const;

  const handleStagePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !reticleLayerRef.value) return;
    event.preventDefault();
    const layer = reticleLayerRef.value;
    const bounds = layer.getBoundingClientRect();
    const videoBounds = getVideoRect();
    const [sx, sy] = stageNorm(event, bounds);

    bindDrag(
      layer,
      event.pointerId,
      (ev) => {
        const [x, y] = stageNorm(ev, bounds);
        draftReticle$.next(createReticleFromDrag(sx, sy, x, y, videoBounds));
      },
      (ev) => {
        const [x, y] = stageNorm(ev, bounds);
        const finalized = createReticleFromDrag(sx, sy, x, y, videoBounds);
        draftReticle$.next(null);
        if (finalized) {
          reticle$.next(finalized);
          resetPeak();
        }
      },
    );
  };

  const startReticleTransform = (event: PointerEvent, mode: "move" | "resize") => {
    if (event.button !== 0 || !reticle$.value || !reticleLayerRef.value) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = reticleLayerRef.value.getBoundingClientRect();
    const videoBounds = getVideoRect();
    const startRect = reticle$.value;
    const ox = event.clientX;
    const oy = event.clientY;

    bindDrag(
      event.currentTarget as HTMLElement,
      event.pointerId,
      (ev) => {
        if (mode === "move") {
          reticle$.next(moveReticle(startRect, (ev.clientX - ox) / Math.max(1, bounds.width), (ev.clientY - oy) / Math.max(1, bounds.height), videoBounds));
        } else {
          const [x, y] = stageNorm(ev, bounds);
          reticle$.next(resizeReticle(startRect, x, y, videoBounds));
        }
      },
      resetPeak,
    );
  };

  const reticleView$ = combineLatest([reticle$, draftReticle$]).pipe(
    map(([rect, draft]) => {
      const shown = draft ?? rect;
      if (!shown) return nothing;
      return html`
        <div
          class=${draft ? "reticle-box is-draft" : "reticle-box"}
          style=${`left:${shown.x * 100}%;top:${shown.y * 100}%;width:${shown.width * 100}%;height:${shown.height * 100}%`}
          title="Drag inside to move measuring area"
          @pointerdown=${(e: PointerEvent) => startReticleTransform(e, "move")}
        >
          <span class="reticle-cross"></span>
          ${
            !draft
              ? html`
                  <button
                    type="button"
                    class="reticle-close"
                    title="Close measuring reticle (revert to full frame)"
                    @pointerdown=${(e: Event) => e.stopPropagation()}
                    @click=${(e: MouseEvent) => {
                      e.preventDefault();
                      e.stopPropagation();
                      reticle$.next(null);
                      draftReticle$.next(null);
                      resetPeak();
                    }}
                  >
                    ×
                  </button>
                  <span
                    class="reticle-resize"
                    title="Drag to resize measuring area"
                    @pointerdown=${(e: PointerEvent) => startReticleTransform(e, "resize")}
                  ></span>
                `
              : nothing
          }
        </div>
      `;
    }),
  );

  const sharpnessHeader$ = select(
    meter$,
    (m) => ({ s: m.sharpness, p: m.peakSharpness }),
    (a, b) => a.s === b.s && a.p === b.p,
  ).pipe(
    map(
      ({ s, p }) => html`
        <span>Sharpness <strong class="shp-val">${s}</strong></span>
        <button
          type="button"
          class="pk-btn mono"
          title="Peak sharpness measured (click to reset)"
          @pointerdown=${(e: Event) => e.stopPropagation()}
          @click=${resetPeak}
        >
          Peak ${p}
        </button>
      `,
    ),
  );

  const exposureHeader$ = combineLatest([meter$, reticle$]).pipe(
    map(([m, rect]) => {
      const h = m.histogram;
      const lum = h ? Math.round(h.meanLumaPercent) : 0;
      const status = h?.exposureStatus ?? "ok";
      const detail = `mean ${lum}%, median ${h ? Math.round(h.medianLumaPercent) : 0}%, 90th pct ${h ? Math.round(h.p90LumaPercent) : 0}%, highlights ${h ? h.highlightClipPercent.toFixed(1) : "0.0"}%, shadows ${h ? h.shadowClipPercent.toFixed(1) : "0.0"}%`;

      const statusBadge =
        status === "both"
          ? html`<span class="flag-under" title=${detail}>Under</span><span class="flag-over" title=${detail}>Over</span>`
          : status === "under"
            ? html`<span class="flag-under" title=${detail}>Under</span>`
            : status === "over"
              ? html`<span class="flag-over" title=${detail}>Over</span>`
              : html`<span class="flag-ok" title=${detail}>OK</span>`;

      return html`
        <span>Exposure ${lum}%</span>
        <span class="meter-flags">
          ${statusBadge}
          <span class="muted" title=${rect ? "Measuring inside drawn area" : "Measuring full frame — drag on preview to select an area"}>
            ${rect ? "Area" : "Full"}
          </span>
        </span>
      `;
    }),
  );

  const template = html`
    <div class="camera-assist-overlay" ?hidden=${observe(isVisible$.pipe(map((v) => !v)))}>
      <div
        class="reticle-layer"
        ${ref(reticleLayerRef)}
        title="Click and drag to draw a sharpness/exposure measuring area"
        @pointerdown=${handleStagePointerDown}
      >
        ${observe(reticleView$)}
      </div>

      ${observe(railsView$)}

      <div class="meter-box is-top-left" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="meter-head mono">${observe(sharpnessHeader$)}</div>
        <canvas ${ref(sharpnessCanvasRef)} width="164" height="34"></canvas>
      </div>

      <div class="meter-box is-top-right" @pointerdown=${(e: Event) => e.stopPropagation()}>
        <div class="meter-head mono">${observe(exposureHeader$)}</div>
        <canvas ${ref(histogramCanvasRef)} width="164" height="38"></canvas>
      </div>
    </div>
  `;

  return withEffect(template, samplingEffect$, settingsRefreshEffect$);
});

function drawVideoToSampleCanvas(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, sampleW: number, sampleH: number, state: CameraSourceState): void {
  const { rotation, flipH, flipV } = state.transform;
  const quarter = rotation === 90 || rotation === 270;
  const drawW = quarter ? sampleH : sampleW;
  const drawH = quarter ? sampleW : sampleH;
  ctx.save();
  ctx.clearRect(0, 0, sampleW, sampleH);
  ctx.translate(sampleW / 2, sampleH / 2);
  if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(video, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawSharpnessGraph(canvas: HTMLCanvasElement | undefined, history: readonly SharpnessSample[], peak: number): void {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (history.length === 0) return;

  const maxVal = history.reduce((m, s) => (s.sharpness > m ? s.sharpness : m), Math.max(1, peak));
  const xFor = (i: number) => (history.length === 1 ? w : ((i + HISTORY_LIMIT - history.length) / (HISTORY_LIMIT - 1)) * w);

  for (let i = 0; i < history.length; i += 1) {
    if (!history[i].focusMarker) continue;
    const x = Math.min(w - 0.5, Math.max(0.5, Math.floor(xFor(i)) + 0.5));
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 3);
    ctx.stroke();
  }

  if (peak > 0) {
    const py = Math.max(2, h - (peak / maxVal) * (h - 4) - 2);
    ctx.strokeStyle = "rgba(74,222,128,0.35)";
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(w, py);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  for (let i = 0; i < history.length; i += 1) {
    const x = xFor(i);
    const y = h - (history[i].sharpness / maxVal) * (h - 4) - 2;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "#4ade80";
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.lineTo(w, h);
  ctx.lineTo(xFor(0), h);
  ctx.closePath();
  ctx.fillStyle = "rgba(74,222,128,0.16)";
  ctx.fill();
}

function drawHistogramGraph(canvas: HTMLCanvasElement | undefined, histogram: HistogramMetrics): void {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "rgba(96,165,250,0.08)";
  ctx.fillRect(0, 0, Math.round((UNDEREXPOSED_MEAN_LUMA / 100) * w), h);
  const overX = Math.round((OVEREXPOSED_MEAN_LUMA / 100) * w);
  ctx.fillStyle = "rgba(248,113,113,0.06)";
  ctx.fillRect(overX, 0, w - overX, h);
  const clipX = Math.round((HIGHLIGHT_CLIP_LUMA / 256) * w);
  ctx.fillStyle = "rgba(248,113,113,0.12)";
  ctx.fillRect(clipX, 0, w - clipX, h);

  const count = histogram.normalizedBins.length;
  const barW = w / count;
  const shadowEnd = Math.floor((SHADOW_CLIP_LUMA / 256) * count);
  const highlightStart = Math.floor((HIGHLIGHT_CLIP_LUMA / 256) * count);
  const hlShadow = histogram.isShadowClipped || histogram.exposureStatus === "under" || histogram.exposureStatus === "both";
  const hlOver = histogram.isHighlightClipped || histogram.exposureStatus === "over" || histogram.exposureStatus === "both";

  for (let i = 0; i < count; i += 1) {
    const bh = Math.round(histogram.normalizedBins[i] * (h - 3));
    if (bh <= 0) continue;
    ctx.fillStyle = i <= shadowEnd && hlShadow ? "#60a5fa" : i >= highlightStart && hlOver ? "#f87171" : "rgba(228,228,231,0.85)";
    ctx.fillRect(Math.floor(i * barW), h - bh, Math.max(1, Math.ceil(barW)), bh);
  }

  ctx.fillStyle =
    histogram.exposureStatus === "over"
      ? "#f87171"
      : histogram.exposureStatus === "under"
        ? "#60a5fa"
        : histogram.exposureStatus === "both"
          ? "#fbbf24"
          : "#4ade80";
  ctx.fillRect(Math.min(w - 1, Math.max(0, Math.round((histogram.meanLumaPercent / 100) * w))), 0, 1, h);
}
