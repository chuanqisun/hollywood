import { describe, expect, it } from "vitest";
import {
  buildLogRtaBands,
  buildWavHeader,
  classifyAudioLevelZone,
  computeAudioMeter,
  computeRtaBandLevels,
  dbToNormalized,
  downsampleWaveformPeaks,
  encodeInterleavedPcmBlock,
  encodeWavPcm,
  estimateWavBytes,
  linearToDb,
  updateRtaPeaks,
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

    // Audio level zones
    expect(classifyAudioLevelZone(-35, false)).toBe("quiet");
    expect(classifyAudioLevelZone(-12, false)).toBe("good");
    expect(classifyAudioLevelZone(-3, false)).toBe("hot");
    expect(classifyAudioLevelZone(-0.5, false)).toBe("clip");
    expect(classifyAudioLevelZone(-10, true)).toBe("clip");

    // Realtime RTA log-spaced bands & FFT bin mapping
    const bands = buildLogRtaBands(8, 30, 16000);
    expect(bands).toHaveLength(8);
    expect(bands[0].minHz).toBeCloseTo(30, 4);
    expect(bands[bands.length - 1].maxHz).toBeCloseTo(16000, 2);
    for (let i = 1; i < bands.length; i += 1) {
      expect(bands[i].centerHz).toBeGreaterThan(bands[i - 1].centerHz);
    }

    // Inject a strong 1 kHz tone into a 1024-bin FFT at 48 kHz (bin ~43)
    const fftDb = new Float32Array(1024).fill(-100);
    const bin1k = Math.round((1000 / 24000) * 1024);
    fftDb[bin1k] = -20;
    const out = new Float32Array(bands.length);
    const levels = computeRtaBandLevels(fftDb, 48000, bands, -80, 0, out);
    expect(levels).toBe(out);
    const band1kIdx = bands.findIndex((b) => b.minHz <= 1000 && b.maxHz >= 1000);
    expect(band1kIdx).toBeGreaterThan(0);
    expect(levels[band1kIdx]).toBeCloseTo(0.75, 2); // -20 dB on [-80, 0] scale
    expect(levels[0]).toBe(0);
    expect(levels[bands.length - 1]).toBe(0);

    // Peak-hold rises immediately and decays gradually
    const rtaPeaks = new Float32Array(bands.length);
    updateRtaPeaks(levels, rtaPeaks, 0.05);
    expect(rtaPeaks[band1kIdx]).toBeCloseTo(0.75, 2);
    const rtaSilent = new Float32Array(bands.length);
    updateRtaPeaks(rtaSilent, rtaPeaks, 0.05);
    expect(rtaPeaks[band1kIdx]).toBeCloseTo(0.7, 2);
  });
});
