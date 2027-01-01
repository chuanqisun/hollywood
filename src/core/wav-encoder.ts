import type { AudioMeterReading } from "./types";

export type WavBitDepth = 16 | 32;

const MIN_DB = -96;
const CLIP_THRESHOLD = 0.99;

export function encodeWavPcm(channelChunks: readonly (readonly Float32Array[])[], sampleRate: number, bitDepth: WavBitDepth = 16): ArrayBuffer {
  const numChannels = Math.max(1, channelChunks.length);
  const totalFrames = channelChunks[0]?.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataByteLength = totalFrames * blockAlign;

  const buffer = new ArrayBuffer(44 + dataByteLength);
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

  const mergedChannels = channelChunks.map((chunks) => mergeFloat32Chunks(chunks, totalFrames));
  let offset = 44;

  if (bitDepth === 32) {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = clampSample(mergedChannels[ch][frame] ?? 0);
        view.setFloat32(offset, sample, true);
        offset += 4;
      }
    }
  } else {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = clampSample(mergedChannels[ch][frame] ?? 0);
        const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
        view.setInt16(offset, int16, true);
        offset += 2;
      }
    }
  }

  return buffer;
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
