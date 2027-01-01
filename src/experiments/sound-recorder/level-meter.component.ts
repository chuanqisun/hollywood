import { html } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, combineLatest, map, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { dbToMeterPercent, formatDb } from "./audio-meter";
import "./level-meter.component.css";
import type { MeterReading } from "./types";

const SCALE_TICKS_DB = [-60, -36, -24, -12, -6, -3, 0] as const;

export interface LevelMeterProps {
  readonly meter$: Observable<MeterReading>;
  readonly muted$: Observable<boolean>;
}

export const LevelMeterComponent = component((props: LevelMeterProps) => {
  const canvasEl$ = new BehaviorSubject<HTMLCanvasElement | null>(null);

  const rmsText$ = props.meter$.pipe(map((m) => formatDb(m.rmsDb)));
  const peakText$ = props.meter$.pipe(map((m) => formatDb(m.peakDb)));
  const clipClass$ = props.meter$.pipe(map((m) => (m.clipping ? "clip-badge is-clipping" : "clip-badge")));

  const drawEffect$ = combineLatest([canvasEl$, props.meter$, props.muted$]).pipe(
    tap(([canvas, reading, muted]) => {
      if (!canvas) return;
      drawMeterCanvas(canvas, reading, muted);
    }),
  );

  const template = html`
    <div class="level-meter">
      <div class="meter-canvas-row">
        <canvas
          class="meter-canvas"
          width="320"
          height="20"
          aria-label="Audio level meter"
          ${ref((el) => canvasEl$.next((el as HTMLCanvasElement | undefined) ?? null))}
        ></canvas>
        <span class=${observe(clipClass$)}>CLIP</span>
      </div>
      <div class="meter-readout">
        <span>RMS <strong>${observe(rmsText$)}</strong></span>
        <span>Peak <strong>${observe(peakText$)}</strong></span>
        <span class="meter-scale">-60 / -12 / -6 / 0 dBFS</span>
      </div>
    </div>
  `;

  return withEffect(template, drawEffect$);
});

function drawMeterCanvas(canvas: HTMLCanvasElement, reading: MeterReading, muted: boolean): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = "#161922";
  ctx.fillRect(0, 0, width, height);

  if (!muted) {
    const rmsPct = dbToMeterPercent(reading.rmsDb) / 100;
    const peakPct = dbToMeterPercent(reading.peakDb) / 100;
    const holdPct = dbToMeterPercent(reading.peakHoldDb) / 100;

    const grad = ctx.createLinearGradient(0, 0, width, 0);
    grad.addColorStop(0, "#1f9d55");
    grad.addColorStop(0.7, "#38b249");
    grad.addColorStop(0.85, "#e0a800");
    grad.addColorStop(0.95, "#e53e3e");
    grad.addColorStop(1, "#ff2e2e");

    // Peak fill (semi-transparent full height)
    if (peakPct > 0) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = grad;
      ctx.fillRect(0, 2, Math.max(1, width * peakPct), height - 4);
      ctx.globalAlpha = 1;
    }

    // RMS solid core bar
    if (rmsPct > 0) {
      ctx.fillStyle = grad;
      ctx.fillRect(0, 4, Math.max(1, width * rmsPct), height - 8);
    }

    // Peak-hold marker
    if (holdPct > 0.01) {
      const holdX = Math.min(width - 2, Math.max(0, Math.round(width * holdPct)));
      ctx.fillStyle = reading.clipping ? "#ff3b30" : "#f8fafc";
      ctx.fillRect(holdX, 1, 2, height - 2);
    }
  }

  // dBFS scale ticks
  ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
  for (const tickDb of SCALE_TICKS_DB) {
    const x = Math.round((dbToMeterPercent(tickDb) / 100) * width);
    ctx.fillRect(Math.min(width - 1, x), 0, 1, 4);
    ctx.fillRect(Math.min(width - 1, x), height - 4, 1, 4);
  }
}
