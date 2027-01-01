import type { MeterReading } from "./types";

export const SILENCE_DB = -100;
export const CLIP_PEAK_THRESHOLD = 0.99;
export const DEFAULT_PEAK_HOLD_DECAY_DB = 0.6;

export const INITIAL_METER_READING: MeterReading = {
  rms: 0,
  peak: 0,
  rmsDb: SILENCE_DB,
  peakDb: SILENCE_DB,
  peakHoldDb: SILENCE_DB,
  clipping: false,
};

export function computeAudioLevel(samples: Float32Array, prevPeakHoldDb = SILENCE_DB, decayDb = DEFAULT_PEAK_HOLD_DECAY_DB): MeterReading {
  if (samples.length === 0) {
    const decayedHold = Math.max(SILENCE_DB, prevPeakHoldDb - decayDb);
    return {
      rms: 0,
      peak: 0,
      rmsDb: SILENCE_DB,
      peakDb: SILENCE_DB,
      peakHoldDb: decayedHold,
      clipping: false,
    };
  }

  let sumSquares = 0;
  let peak = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (!Number.isFinite(s)) continue;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSquares += s * s;
  }

  const rms = Math.sqrt(sumSquares / samples.length);
  const rmsDb = linearToDbfs(rms);
  const peakDb = linearToDbfs(peak);
  const decayedPrev = Math.max(SILENCE_DB, prevPeakHoldDb - Math.max(0, decayDb));
  const peakHoldDb = Math.max(peakDb, decayedPrev);
  const clipping = peak >= CLIP_PEAK_THRESHOLD;

  return {
    rms,
    peak,
    rmsDb,
    peakDb,
    peakHoldDb,
    clipping,
  };
}

export function linearToDbfs(amplitude: number): number {
  if (!Number.isFinite(amplitude) || amplitude <= 0) return SILENCE_DB;
  const db = 20 * Math.log10(amplitude);
  if (db < SILENCE_DB) return SILENCE_DB;
  if (db > 0) return 0;
  return db;
}

export function dbToMeterPercent(db: number, minDb = -60, maxDb = 0): number {
  if (!Number.isFinite(db) || db <= minDb) return 0;
  if (db >= maxDb) return 100;
  return ((db - minDb) / (maxDb - minDb)) * 100;
}

export function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= -90) return "-∞ dB";
  return `${db.toFixed(1)} dB`;
}
