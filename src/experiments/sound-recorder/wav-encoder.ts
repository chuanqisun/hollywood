import type { WavBitDepth } from "./types";

const WAV_HEADER_BYTES = 44;
const PCM_FORMAT_INT = 1;
const PCM_FORMAT_IEEE_FLOAT = 3;

export function encodeWav(channels: readonly Float32Array[], sampleRate: number, bitDepth: WavBitDepth = 16): ArrayBuffer {
  if (channels.length === 0) {
    throw new RangeError("encodeWav requires at least one channel");
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`Invalid sampleRate: ${sampleRate}`);
  }

  const numChannels = channels.length;
  const frameCount = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = Math.round(sampleRate) * blockAlign;
  const dataSize = frameCount * blockAlign;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? PCM_FORMAT_IEEE_FLOAT : PCM_FORMAT_INT, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = WAV_HEADER_BYTES;
  if (bitDepth === 16) {
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = frame < channels[ch].length ? channels[ch][frame] : 0;
        view.setInt16(offset, floatToInt16(sample), true);
        offset += 2;
      }
    }
  } else {
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = frame < channels[ch].length ? channels[ch][frame] : 0;
        view.setFloat32(offset, clampSample(sample), true);
        offset += 4;
      }
    }
  }

  return buffer;
}

export function createWavBlob(channels: readonly Float32Array[], sampleRate: number, bitDepth: WavBitDepth = 16): Blob {
  return new Blob([encodeWav(channels, sampleRate, bitDepth)], { type: "audio/wav" });
}

export function mergeChannelChunks(chunks: readonly (readonly Float32Array[])[], channelCount: number): Float32Array[] {
  const safeChannelCount = Math.max(1, channelCount);
  let totalFrames = 0;
  for (const chunk of chunks) {
    if (chunk.length > 0) {
      totalFrames += chunk[0].length;
    }
  }

  const merged: Float32Array[] = Array.from({ length: safeChannelCount }, () => new Float32Array(totalFrames));
  let writeOffset = 0;

  for (const chunk of chunks) {
    if (chunk.length === 0) continue;
    const chunkFrames = chunk[0].length;
    for (let ch = 0; ch < safeChannelCount; ch += 1) {
      const source = chunk[ch] ?? chunk[0];
      if (source.length === chunkFrames) {
        merged[ch].set(source, writeOffset);
      } else {
        const limit = Math.min(source.length, chunkFrames);
        for (let i = 0; i < limit; i += 1) {
          merged[ch][writeOffset + i] = source[i];
        }
      }
    }
    writeOffset += chunkFrames;
  }

  return merged;
}

export function estimateWavByteSize(frameCount: number, channelCount: number, bitDepth: WavBitDepth): number {
  return WAV_HEADER_BYTES + Math.max(0, frameCount) * Math.max(1, channelCount) * (bitDepth / 8);
}

export function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  if (sample > 1) return 1;
  if (sample < -1) return -1;
  return sample;
}

export function floatToInt16(sample: number): number {
  const clamped = clampSample(sample);
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
