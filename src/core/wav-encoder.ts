import type { AudioMeterReading } from "./types";

export type WavBitDepth = 16 | 32;

const MIN_DB = -96;
const CLIP_THRESHOLD = 0.99;

export function buildWavHeader(totalFrames: number, channelCount: number, sampleRate: number, bitDepth: WavBitDepth = 16): Uint8Array {
  const numChannels = Math.max(1, channelCount);
  const safeFrames = Math.max(0, Math.floor(totalFrames));
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataByteLength = safeFrames * blockAlign;

  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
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
        const src = channels[ch] ?? channels[0];
        const sample = clampSample(src[frame] ?? 0);
        view.setFloat32(offset, sample, true);
        offset += 4;
      }
    }
  } else {
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const src = channels[ch] ?? channels[0];
        const sample = clampSample(src[frame] ?? 0);
        const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
        view.setInt16(offset, int16, true);
        offset += 2;
      }
    }
  }

  return new Uint8Array(buffer);
}

export function encodeWavPcm(channelChunks: readonly (readonly Float32Array[])[], sampleRate: number, bitDepth: WavBitDepth = 16): ArrayBuffer {
  const numChannels = Math.max(1, channelChunks.length);
  const totalFrames = channelChunks[0]?.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0;
  const mergedChannels = channelChunks.map((chunks) => mergeFloat32Chunks(chunks, totalFrames));
  const header = buildWavHeader(totalFrames, numChannels, sampleRate, bitDepth);
  const body = encodeInterleavedPcmBlock(mergedChannels, numChannels, bitDepth);
  const out = new Uint8Array(header.byteLength + body.byteLength);
  out.set(header, 0);
  out.set(body, header.byteLength);
  return out.buffer;
}

/**
 * Downsamples an arbitrary-length stream of peak amplitude samples (`0..1`) into a fixed
 * number of visual waveform bars (`barCount`), preserving transients via max-pooling.
 */
export function downsampleWaveformPeaks(samples: readonly number[], barCount = 40): readonly number[] {
  const count = Math.max(1, Math.floor(barCount));
  if (samples.length === 0) {
    return new Array<number>(count).fill(0);
  }
  const result = new Array<number>(count).fill(0);
  if (samples.length <= count) {
    for (let i = 0; i < count; i += 1) {
      const idx = Math.min(samples.length - 1, Math.floor((i / count) * samples.length));
      result[i] = clamp01Peak(samples[idx]);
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

function clamp01Peak(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

export function estimateWavBytes(frameCount: number, channelCount: number, bitDepth: WavBitDepth): number {
  return 44 + Math.max(0, frameCount) * Math.max(1, channelCount) * (bitDepth / 8);
}

export function computeAudioMeter(samples: Float32Array): AudioMeterReading {
  if (samples.length === 0) {
    return { rms: 0, peak: 0, rmsDb: MIN_DB, peakDb: MIN_DB, clipped: false };
  }
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i]);
    sumSq += abs * abs;
    if (abs > peak) peak = abs;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return {
    rms,
    peak,
    rmsDb: linearToDb(rms),
    peakDb: linearToDb(peak),
    clipped: peak >= CLIP_THRESHOLD,
  };
}

export function linearToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return MIN_DB;
  return Math.max(MIN_DB, 20 * Math.log10(linear));
}

export function dbToNormalized(db: number, floorDb = -60): number {
  if (!Number.isFinite(db) || db <= floorDb) return 0;
  if (db >= 0) return 1;
  return (db - floorDb) / (0 - floorDb);
}

export type AudioLevelZone = "quiet" | "good" | "hot" | "clip";

export function classifyAudioLevelZone(peakDb: number, clipped: boolean): AudioLevelZone {
  if (clipped || peakDb >= -1) return "clip";
  if (peakDb >= -6) return "hot";
  if (peakDb >= -20) return "good";
  return "quiet";
}

export interface RtaBandSpec {
  readonly minHz: number;
  readonly maxHz: number;
  readonly centerHz: number;
}

/**
 * Builds `bandCount` logarithmically spaced frequency bands covering `[minHz, maxHz]`.
 */
export function buildLogRtaBands(bandCount = 36, minHz = 30, maxHz = 20000): readonly RtaBandSpec[] {
  const count = Math.max(1, Math.floor(bandCount));
  const lo = Math.max(1, minHz);
  const hi = Math.max(lo + 1, maxHz);
  const ratio = hi / lo;
  const bands: RtaBandSpec[] = [];

  for (let i = 0; i < count; i += 1) {
    const f0 = lo * Math.pow(ratio, i / count);
    const f1 = lo * Math.pow(ratio, (i + 1) / count);
    bands.push({
      minHz: f0,
      maxHz: f1,
      centerHz: Math.sqrt(f0 * f1),
    });
  }
  return bands;
}

/**
 * Maps Web Audio `AnalyserNode.getFloatFrequencyData` bins (dB for `[0..sampleRate/2]`)
 * into normalized `0..1` bar heights across log-spaced RTA bands.
 * Reuses `out` when provided so the animation loop allocates zero garbage per frame.
 */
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
    const lowPos = (band.minHz / nyquist) * binCount;
    const highPos = (band.maxHz / nyquist) * binCount;
    const startBin = Math.max(1, Math.ceil(lowPos));
    const endBin = Math.min(binCount - 1, Math.floor(highPos));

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
      const frac = centerPos - b0;
      const v0 = Number.isFinite(fftDb[b0]) ? fftDb[b0] : floorDb;
      const v1 = Number.isFinite(fftDb[b1]) ? fftDb[b1] : floorDb;
      bandDb = v0 + (v1 - v0) * frac;
    }

    if (!Number.isFinite(bandDb) || bandDb <= floorDb) {
      result[i] = 0;
    } else if (bandDb >= ceilDb) {
      result[i] = 1;
    } else {
      result[i] = (bandDb - floorDb) / spanDb;
    }
  }

  return result;
}

/**
 * Updates per-band peak-hold levels in place with gentle linear falloff.
 */
export function updateRtaPeaks(levels: Float32Array, peaks: Float32Array, decay = 0.012): void {
  const len = Math.min(levels.length, peaks.length);
  for (let i = 0; i < len; i += 1) {
    const cur = levels[i];
    const decayed = Math.max(0, peaks[i] - decay);
    peaks[i] = cur > decayed ? cur : decayed;
  }
}

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  if (sample > 1) return 1;
  if (sample < -1) return -1;
  return sample;
}

function mergeFloat32Chunks(chunks: readonly Float32Array[], totalFrames: number): Float32Array {
  const out = new Float32Array(totalFrames);
  let pos = 0;
  for (const chunk of chunks) {
    const remaining = totalFrames - pos;
    if (remaining <= 0) break;
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    out.set(slice, pos);
    pos += slice.length;
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
