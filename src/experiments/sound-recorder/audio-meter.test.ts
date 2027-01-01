import { describe, expect, it } from "vitest";
import { SILENCE_DB, computeAudioLevel, dbToMeterPercent, formatDb, linearToDbfs } from "./audio-meter";

describe("audio-meter", () => {
  it("reports silence cleanly on zero or empty buffers", () => {
    const zero = computeAudioLevel(new Float32Array(256));
    expect(zero.rms).toBe(0);
    expect(zero.peak).toBe(0);
    expect(zero.rmsDb).toBe(SILENCE_DB);
    expect(zero.peakDb).toBe(SILENCE_DB);
    expect(zero.clipping).toBe(false);

    const empty = computeAudioLevel(new Float32Array(0));
    expect(empty.rmsDb).toBe(SILENCE_DB);
    expect(empty.clipping).toBe(false);
  });

  it("computes accurate dBFS and clipping detection for known amplitudes", () => {
    const fullScale = computeAudioLevel(new Float32Array([1.0, -1.0, 1.0, -1.0]));
    expect(fullScale.rms).toBeCloseTo(1.0, 5);
    expect(fullScale.peak).toBeCloseTo(1.0, 5);
    expect(fullScale.rmsDb).toBeCloseTo(0, 4);
    expect(fullScale.peakDb).toBeCloseTo(0, 4);
    expect(fullScale.clipping).toBe(true);

    const halfScale = computeAudioLevel(new Float32Array([0.5, -0.5, 0.5, -0.5]));
    expect(halfScale.rmsDb).toBeCloseTo(-6.0206, 3);
    expect(halfScale.peakDb).toBeCloseTo(-6.0206, 3);
    expect(halfScale.clipping).toBe(false);
  });

  it("computes expected -3.01 dB RMS for a full-scale sine wave", () => {
    const length = 1024;
    const sine = new Float32Array(length);
    for (let i = 0; i < length; i += 1) {
      sine[i] = Math.sin((2 * Math.PI * 8 * i) / length);
    }

    const reading = computeAudioLevel(sine);
    expect(reading.peak).toBeCloseTo(1.0, 3);
    expect(reading.rms).toBeCloseTo(Math.SQRT1_2, 3);
    expect(reading.rmsDb).toBeCloseTo(-3.0103, 2);
    expect(reading.clipping).toBe(true);
  });

  it("holds and decays peakHoldDb across quieter subsequent frames", () => {
    const loud = computeAudioLevel(new Float32Array([0.5, 0.5]), SILENCE_DB, 1.0);
    const quiet = computeAudioLevel(new Float32Array([0.05, 0.05]), loud.peakHoldDb, 1.0);

    expect(quiet.peakHoldDb).toBeCloseTo(loud.peakDb - 1.0, 4);
    expect(quiet.peakDb).toBeLessThan(quiet.peakHoldDb);
  });

  it("ignores non-finite samples and converts dB to percentage & strings", () => {
    const noisy = computeAudioLevel(new Float32Array([Number.NaN, 0.25, Number.POSITIVE_INFINITY, -0.25]));
    expect(noisy.peak).toBeCloseTo(0.25, 5);
    expect(noisy.clipping).toBe(false);

    expect(linearToDbfs(0)).toBe(SILENCE_DB);
    expect(dbToMeterPercent(-60)).toBe(0);
    expect(dbToMeterPercent(-30)).toBe(50);
    expect(dbToMeterPercent(0)).toBe(100);
    expect(dbToMeterPercent(-100)).toBe(0);
    expect(formatDb(-100)).toBe("-∞ dB");
    expect(formatDb(-12.34)).toBe("-12.3 dB");
  });
});
