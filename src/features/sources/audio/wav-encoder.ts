import type { AudioMeterReading } from "../../../shared/media-types";

export type WavBitDepth = 16 | 32;
export type AudioLevelZone = "quiet" | "good" | "hot" | "clip";

export interface RtaBandSpec {
  readonly minHz: number;
  readonly maxHz: number;
  readonly centerHz: number;
}

const MIN_DB = -96;
const CLIP_THRESHOLD = 0.99;

export function buildWavHeader(totalFrames: number, channelCount: number, sampleRate: number, bitDepth: WavBitDepth = 16): Uint8Array {
  const numChannels = Math.max(1, channelCount);
  const safeFrames = Math.max(0, Math.floor(totalFrames));
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = safeFrames * blockAlign;

  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataByteLength, true);

  return new Uint8Array(buffer);
}

export function encodeInterleavedPcmBlock(channels: readonly Float32Array[], channelCount: number, bitDepth: WavBitDepth = 16): Uint8Array {
  const numChannels = Math.max(1, channelCount);
  const frameCount = channels[0]?.length ?? 0;
  if (frameCount === 0) return new Uint8Array(0);

  const bytesPerSample = bitDepth / 8;
  const buffer = new ArrayBuffer(frameCount * numChannels * bytesPerSample);
  const view = new DataView(buffer);
  let offset = 0;

  if (bitDepth === 32) {
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        view.setFloat32(offset, clampSample((channels[ch] ?? channels[0])[frame] ?? 0), true);
        offset += 4;
      }
    }
  } else {
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = clampSample((channels[ch] ?? channels[0])[frame] ?? 0);
        view.setInt16(offset, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true);
        offset += 2;
      }
    }
  }

  return new Uint8Array(buffer);
}

export function downsampleWaveformPeaks(samples: readonly number[], barCount = 40): readonly number[] {
  const count = Math.max(1, Math.floor(barCount));
  if (samples.length === 0) return new Array<number>(count).fill(0);

  const result = new Array<number>(count).fill(0);
  if (samples.length <= count) {
    for (let i = 0; i < count; i += 1) {
      result[i] = clamp01Peak(samples[Math.min(samples.length - 1, Math.floor((i / count) * samples.length))]);
    }
    return result;
  }

  const bucketSize = samples.length / count;
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    let maxPeak = 0;
    for (let j = start; j < end && j < samples.length; j += 1) {
      const val = clamp01Peak(samples[j]);
      if (val > maxPeak) maxPeak = val;
    }
    result[i] = maxPeak;
  }
  return result;
}

export function estimateWavBytes(frameCount: number, channelCount: number, bitDepth: WavBitDepth): number {
  return 44 + Math.max(0, frameCount) * Math.max(1, channelCount) * (bitDepth / 8);
}

export function computeAudioMeter(samples: Float32Array): AudioMeterReading {
  if (samples.length === 0) return { rms: 0, peak: 0, rmsDb: MIN_DB, peakDb: MIN_DB, clipped: false };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i]);
    sumSq += abs * abs;
    if (abs > peak) peak = abs;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return { rms, peak, rmsDb: linearToDb(rms), peakDb: linearToDb(peak), clipped: peak >= CLIP_THRESHOLD };
}

export function linearToDb(linear: number): number {
  return !Number.isFinite(linear) || linear <= 0 ? MIN_DB : Math.max(MIN_DB, 20 * Math.log10(linear));
}

export function dbToNormalized(db: number, floorDb = -60): number {
  if (!Number.isFinite(db) || db <= floorDb) return 0;
  return db >= 0 ? 1 : (db - floorDb) / (0 - floorDb);
}

export function classifyAudioLevelZone(peakDb: number, clipped: boolean): AudioLevelZone {
  if (clipped || peakDb >= -1) return "clip";
  if (peakDb >= -6) return "hot";
  if (peakDb >= -20) return "good";
  return "quiet";
}

export function buildLogRtaBands(bandCount = 36, minHz = 30, maxHz = 20000): readonly RtaBandSpec[] {
  const count = Math.max(1, Math.floor(bandCount));
  const lo = Math.max(1, minHz);
  const hi = Math.max(lo + 1, maxHz);
  const ratio = hi / lo;
  const bands: RtaBandSpec[] = [];
  for (let i = 0; i < count; i += 1) {
    const f0 = lo * Math.pow(ratio, i / count);
    const f1 = lo * Math.pow(ratio, (i + 1) / count);
    bands.push({ minHz: f0, maxHz: f1, centerHz: Math.sqrt(f0 * f1) });
  }
  return bands;
}

export function computeRtaBandLevels(
  fftDb: Float32Array,
  sampleRate: number,
  bands: readonly RtaBandSpec[],
  floorDb = -80,
  ceilDb = 0,
  out?: Float32Array,
): Float32Array {
  const result = out && out.length === bands.length ? out : new Float32Array(bands.length);
  const binCount = fftDb.length;
  const nyquist = sampleRate / 2;
  const spanDb = Math.max(1, ceilDb - floorDb);

  if (binCount === 0 || nyquist <= 0) {
    result.fill(0);
    return result;
  }

  for (let i = 0; i < bands.length; i += 1) {
    const band = bands[i];
    const startBin = Math.max(1, Math.ceil((band.minHz / nyquist) * binCount));
    const endBin = Math.min(binCount - 1, Math.floor((band.maxHz / nyquist) * binCount));

    let bandDb = -Infinity;
    if (startBin <= endBin) {
      for (let b = startBin; b <= endBin; b += 1) {
        const v = fftDb[b];
        if (Number.isFinite(v) && v > bandDb) bandDb = v;
      }
    } else {
      const centerPos = Math.max(1, Math.min(binCount - 1, (band.centerHz / nyquist) * binCount));
      const b0 = Math.floor(centerPos);
      const b1 = Math.min(binCount - 1, b0 + 1);
      const v0 = Number.isFinite(fftDb[b0]) ? fftDb[b0] : floorDb;
      const v1 = Number.isFinite(fftDb[b1]) ? fftDb[b1] : floorDb;
      bandDb = v0 + (v1 - v0) * (centerPos - b0);
    }

    result[i] = !Number.isFinite(bandDb) || bandDb <= floorDb ? 0 : bandDb >= ceilDb ? 1 : (bandDb - floorDb) / spanDb;
  }

  return result;
}

export function updateRtaPeaks(levels: Float32Array, peaks: Float32Array, decay = 0.012): void {
  const len = Math.min(levels.length, peaks.length);
  for (let i = 0; i < len; i += 1) {
    const decayed = Math.max(0, peaks[i] - decay);
    peaks[i] = levels[i] > decayed ? levels[i] : decayed;
  }
}

function clamp01Peak(v: number): number {
  return !Number.isFinite(v) || v <= 0 ? 0 : Math.min(1, v);
}

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return sample > 1 ? 1 : sample < -1 ? -1 : sample;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
}
