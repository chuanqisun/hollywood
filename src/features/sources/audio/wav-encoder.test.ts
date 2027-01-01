import { describe, expect, it } from "vitest";
import {
  buildMicConstraintFallbacks,
  buildSystemAudioDisplayOptions,
  DEFAULT_MIC_DSP,
  DEFAULT_SYSTEM_AUDIO_OPTIONS,
  RAW_LOOPBACK_MIC_DSP,
} from "./audio-constraints";
import {
  buildLogRtaBands,
  buildWavHeader,
  classifyAudioLevelZone,
  computeAudioMeter,
  computeRtaBandLevels,
  dbToNormalized,
  downsampleWaveformPeaks,
  encodeInterleavedPcmBlock,
  estimateWavBytes,
  updateRtaPeaks,
} from "./wav-encoder";

describe("audio constraints, WAV streaming encoder, and RTA metering", () => {
  it("produces fallback mic constraints for experimental voice DSP and configures raw loopback stereo", () => {
    const experimental = buildMicConstraintFallbacks({ ...DEFAULT_MIC_DSP, echoCancellation: "remote-only", voiceIsolation: true }, "mic-1");
    expect(experimental.length).toBe(3);
    expect(experimental[0].voiceIsolation).toBe(true);
    expect(experimental[1].voiceIsolation).toBeUndefined();
    expect(experimental[2]).toEqual({ deviceId: { exact: "mic-1" } });

    const loopback = buildMicConstraintFallbacks(RAW_LOOPBACK_MIC_DSP);
    expect(loopback[0].echoCancellation).toBe(false);
    expect(loopback[0].noiseSuppression).toBe(false);
    expect(loopback[0].channelCount).toEqual({ ideal: 2 });

    const sysOpts = buildSystemAudioDisplayOptions({ ...DEFAULT_SYSTEM_AUDIO_OPTIONS, suppressLocalAudioPlayback: true });
    expect((sysOpts.audio as Record<string, unknown>).suppressLocalAudioPlayback).toBe(true);
  });

  it("encodes valid RIFF/WAVE headers and interleaved 16-bit PCM & 32-bit float blocks", () => {
    const left = new Float32Array([0, 0.5, -0.5, 1]);
    const right = new Float32Array([0, -0.5, 0.5, -1]);

    const header16 = buildWavHeader(4, 2, 48000, 16);
    const body16 = encodeInterleavedPcmBlock([left, right], 2, 16);
    expect(header16.byteLength + body16.byteLength).toBe(estimateWavBytes(4, 2, 16));

    const view16 = new DataView(header16.buffer);
    expect(view16.getUint16(20, true)).toBe(1); // PCM
    expect(view16.getUint16(22, true)).toBe(2);
    expect(view16.getUint32(24, true)).toBe(48000);
    expect(view16.getUint32(40, true)).toBe(body16.byteLength);

    const header32 = buildWavHeader(4, 1, 44100, 32);
    const body32 = encodeInterleavedPcmBlock([left], 1, 32);
    expect(new DataView(header32.buffer).getUint16(20, true)).toBe(3); // IEEE float
    expect(header32.byteLength + body32.byteLength).toBe(estimateWavBytes(4, 1, 32));
  });

  it("computes audio meter levels, waveform peak downsampling, and log-spaced RTA bands", () => {
    const silent = computeAudioMeter(new Float32Array(256));
    expect(silent.clipped).toBe(false);
    expect(classifyAudioLevelZone(silent.peakDb, silent.clipped)).toBe("quiet");

    const loud = computeAudioMeter(new Float32Array([0, 1.0, -1.0, 0.5]));
    expect(loud.clipped).toBe(true);
    expect(classifyAudioLevelZone(loud.peakDb, loud.clipped)).toBe("clip");
    expect(dbToNormalized(0)).toBe(1);
    expect(dbToNormalized(-96)).toBe(0);

    // Max-pooling preserves sharp transients when downsampling
    const peaks = downsampleWaveformPeaks([0.1, 0.1, 0.95, 0.1, 0.2, 0.2, 0.2, 0.2], 2);
    expect(peaks).toEqual([0.95, 0.2]);

    const bands = buildLogRtaBands(12, 30, 20000);
    expect(bands).toHaveLength(12);
    for (let i = 1; i < bands.length; i += 1) {
      expect(bands[i].centerHz).toBeGreaterThan(bands[i - 1].centerHz);
    }

    const fft = new Float32Array(1024).fill(-80);
    fft[43] = -10; // ~1 kHz at 48 kHz
    const levels = computeRtaBandLevels(fft, 48000, bands, -80, 0);
    const maxBandLevel = Math.max(...levels);
    expect(maxBandLevel).toBeGreaterThan(0.8);

    const hold = new Float32Array(12);
    updateRtaPeaks(levels, hold, 0.05);
    expect(Math.max(...hold)).toBeCloseTo(maxBandLevel, 4);
    updateRtaPeaks(new Float32Array(12), hold, 0.05);
    expect(Math.max(...hold)).toBeCloseTo(maxBandLevel - 0.05, 4);
  });
});
