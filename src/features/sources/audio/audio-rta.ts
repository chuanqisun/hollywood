import { buildLogRtaBands, classifyAudioLevelZone, dbToNormalized } from "./wav-encoder";

export const RTA_MIN_HZ = 30;
export const RTA_MAX_HZ = 20_000;
export const RTA_FLOOR_DB = -80;
export const RTA_BANDS = buildLogRtaBands(36, RTA_MIN_HZ, RTA_MAX_HZ);

const RTA_DB_MARKS = [0, -20, -40, -60, -80] as const;
const RTA_FREQ_MARKS = [
  { hz: 63, label: "63" },
  { hz: 125, label: "125" },
  { hz: 250, label: "250" },
  { hz: 500, label: "500" },
  { hz: 1000, label: "1k" },
  { hz: 2000, label: "2k" },
  { hz: 4000, label: "4k" },
  { hz: 8000, label: "8k" },
  { hz: 16000, label: "16k" },
] as const;

export function drawRealtimeRta(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
  bandLevels: Float32Array,
  bandPeaks: Float32Array,
  liveRmsDb: number,
  livePeakDb: number,
  livePeakHold: number,
  liveClipped: boolean,
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const axisW = 30;
  const liveW = 12;
  const liveGap = 10;
  const rightPad = 2;
  const topPad = 8;
  const botPad = 18;
  const plotH = Math.max(20, h - topPad - botPad);
  const plotX = axisW;
  const plotW = Math.max(40, w - axisW - liveW - liveGap - rightPad);
  const liveX = Math.round(plotX + plotW + liveGap);
  const logSpan = Math.log(RTA_MAX_HZ / RTA_MIN_HZ);

  const yForDb = (db: number): number => topPad + (1 - dbToNormalized(db, RTA_FLOOR_DB)) * plotH;
  const xForHz = (hz: number): number => plotX + (Math.log(hz / RTA_MIN_HZ) / logSpan) * plotW;

  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const db of RTA_DB_MARKS) {
    const y = Math.floor(yForDb(db)) + 0.5;
    ctx.strokeStyle = db === 0 ? "rgba(248, 113, 113, 0.3)" : db === -20 ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(w - rightPad, y);
    ctx.stroke();

    ctx.fillStyle = "rgba(228, 228, 231, 0.52)";
    ctx.fillText(db === 0 ? "0" : String(db), axisW - 6, y);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const mark of RTA_FREQ_MARKS) {
    const x = Math.floor(xForHz(mark.hz)) + 0.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, topPad);
    ctx.lineTo(x, topPad + plotH);
    ctx.stroke();

    ctx.fillStyle = "rgba(228, 228, 231, 0.52)";
    ctx.fillText(mark.label, x, topPad + plotH + 4);
  }

  const count = bandLevels.length;
  const bottomY = Math.round(topPad + plotH);

  for (let i = 0; i < count; i += 1) {
    const level = bandLevels[i];
    const peak = bandPeaks[i];
    const x0 = Math.round(plotX + (i / count) * plotW);
    const x1 = Math.round(plotX + ((i + 1) / count) * plotW);
    const gap = x1 - x0 >= 6 ? 2 : 1;
    const x = x0 + Math.floor(gap / 2);
    const barW = Math.max(1, x1 - x0 - gap);

    if (level > 0.005) {
      const barH = Math.max(1, Math.round(level * plotH));
      const approxDb = RTA_FLOOR_DB + level * (0 - RTA_FLOOR_DB);
      ctx.fillStyle =
        approxDb >= -6
          ? "rgba(248, 113, 113, 0.8)"
          : approxDb >= -18
            ? "rgba(251, 191, 36, 0.72)"
            : approxDb >= -42
              ? "rgba(74, 222, 128, 0.64)"
              : "rgba(228, 228, 231, 0.36)";
      ctx.fillRect(x, bottomY - barH, barW, barH);
    }

    if (peak > 0.01) {
      const peakY = Math.round(bottomY - peak * plotH);
      const peakDb = RTA_FLOOR_DB + peak * (0 - RTA_FLOOR_DB);
      ctx.fillStyle = peakDb >= -6 ? "#f87171" : peakDb >= -18 ? "#fbbf24" : peakDb >= -42 ? "#4ade80" : "rgba(228, 228, 231, 0.78)";
      ctx.fillRect(x, peakY, barW, 2);
    }
  }

  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(liveX, topPad, liveW, bottomY - topPad);

  const liveNormRms = dbToNormalized(liveRmsDb, RTA_FLOOR_DB);
  const liveZone = classifyAudioLevelZone(livePeakDb, liveClipped);
  const liveColor = liveZone === "clip" ? "#f87171" : liveZone === "hot" ? "#fbbf24" : liveZone === "good" ? "#4ade80" : "#d4d4d8";

  if (liveNormRms > 0.005) {
    const liveH = Math.max(1, Math.round(liveNormRms * plotH));
    ctx.fillStyle = liveColor;
    ctx.fillRect(liveX, bottomY - liveH, liveW, liveH);
  }

  if (livePeakHold > 0.01) {
    const holdY = Math.round(bottomY - livePeakHold * plotH);
    ctx.fillStyle = liveClipped ? "#f87171" : "#ffffff";
    ctx.fillRect(liveX, holdY, liveW, 2);
  }
}
