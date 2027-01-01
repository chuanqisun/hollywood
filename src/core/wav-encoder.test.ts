import { describe, expect, it } from "vitest";
import {
  buildWavHeader,
  computeAudioMeter,
  dbToNormalized,
  downsampleWaveformPeaks,
  encodeInterleavedPcmBlock,
  encodeWavPcm,
  estimateWavBytes,
  linearToDb,
} from "./wav-encoder";

describe("wav-encoder & audio metering", () => {
  it("encodes valid 16-bit stereo RIFF/WAVE PCM with clamping and interleaving", () => {
    const left = [new Float32Array([0, 1.5, -1.5, 0.5])];
    const right = [new Float32Array([-0.5, 0, 1.0, -1.0])];
    const buf = encodeWavPcm([left, right], 48000, 16);
    const view = new DataView(buf);

    expect(buf.byteLength).toBe(44 + 4 * 2 * 2);
    expect(estimateWavBytes(4, 2, 16)).toBe(buf.byteLength);
    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe("RIFF");
    expect(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11))).toBe("WAVE");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(16);

    // Frame 1: left clamped to +1.0 -> 32767, right 0 -> 0
    expect(view.getInt16(44 + 4, true)).toBe(32767);
    expect(view.getInt16(44 + 6, true)).toBe(0);
    // Frame 2: left clamped to -1.0 -> -32768
    expect(view.getInt16(44 + 8, true)).toBe(-32768);

    // Streaming header + interleaved PCM block matches monolithic encodeWavPcm byte-for-byte
    const header = buildWavHeader(4, 2, 48000, 16);
    const pcm = encodeInterleavedPcmBlock([left[0], right[0]], 2, 16);
    const stitched = new Uint8Array(header.byteLength + pcm.byteLength);
    stitched.set(header, 0);
    stitched.set(pcm, header.byteLength);
    expect(Array.from(stitched)).toEqual(Array.from(new Uint8Array(buf)));
  });

  it("encodes valid 32-bit IEEE float mono WAV", () => {
    const mono = [new Float32Array([0.25, -0.75])];
    const buf = encodeWavPcm([mono], 44100, 32);
    const view = new DataView(buf);

    expect(buf.byteLength).toBe(44 + 2 * 4);
    expect(view.getUint16(20, true)).toBe(3); // IEEE float
    expect(view.getUint16(34, true)).toBe(32);
    expect(view.getFloat32(44, true)).toBeCloseTo(0.25, 5);
    expect(view.getFloat32(48, true)).toBeCloseTo(-0.75, 5);
  });

  it("computes RMS/Peak dBFS, clipping, and downsampled audio waveform peaks accurately", () => {
    const silent = computeAudioMeter(new Float32Array([0, 0, 0]));
    expect(silent.rmsDb).toBe(-96);
    expect(silent.clipped).toBe(false);

    const fullScale = computeAudioMeter(new Float32Array([1, -1, 1, -1]));
    expect(fullScale.rmsDb).toBeCloseTo(0, 3);
    expect(fullScale.peakDb).toBeCloseTo(0, 3);
    expect(fullScale.clipped).toBe(true);

    expect(linearToDb(0.5)).toBeCloseTo(-6.02, 1);
    expect(dbToNormalized(-60)).toBe(0);
    expect(dbToNormalized(-30)).toBeCloseTo(0.5, 4);
    expect(dbToNormalized(0)).toBe(1);

    // Downsampling preserves transient spikes via max-pooling
    expect(downsampleWaveformPeaks([], 8)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    const peaks = downsampleWaveformPeaks([0.1, 0.9, 0.2, 0.1, 0.05, 0.6, 0.0, 0.3], 4);
    expect(peaks).toEqual([0.9, 0.2, 0.6, 0.3]);
    expect(downsampleWaveformPeaks([0.2, 0.8], 4)).toEqual([0.2, 0.2, 0.8, 0.8]);
  });
});
