import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIC_DSP,
  DEFAULT_SYSTEM_AUDIO_OPTIONS,
  RAW_LOOPBACK_MIC_DSP,
  buildMicConstraintFallbacks,
  buildMicConstraints,
  buildSystemAudioDisplayOptions,
  toEchoCancellationValue,
} from "./audio-constraints";

describe("audio constraints", () => {
  it("maps echoCancellation modes and builds mic constraints with fallbacks", () => {
    expect(toEchoCancellationValue("false")).toBe(false);
    expect(toEchoCancellationValue("true")).toBe(true);
    expect(toEchoCancellationValue("remote-only")).toBe("remote-only");
    expect(toEchoCancellationValue("all")).toBe("all");

    const dsp = {
      ...DEFAULT_MIC_DSP,
      echoCancellation: "remote-only" as const,
      voiceIsolation: true,
      channelCount: 2,
      sampleRate: 48000,
    };

    const primary = buildMicConstraints(dsp, "mic-1");
    expect(primary).toEqual({
      echoCancellation: "remote-only",
      noiseSuppression: true,
      autoGainControl: true,
      voiceIsolation: true,
      deviceId: { exact: "mic-1" },
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
    });

    const fallbacks = buildMicConstraintFallbacks(dsp, "mic-1");
    expect(fallbacks).toHaveLength(3);
    expect(fallbacks[1]).not.toHaveProperty("voiceIsolation");
    expect(fallbacks[1].echoCancellation).toBe(true);
    expect(fallbacks[2]).toEqual({ deviceId: { exact: "mic-1" } });
  });

  it("builds system-audio display capture options with DSP disabled for clean output capture", () => {
    const opts = buildSystemAudioDisplayOptions(DEFAULT_SYSTEM_AUDIO_OPTIONS);
    expect(opts.video).toBe(true);
    expect(opts.systemAudio).toBe("include");
    expect(opts.windowAudio).toBe("window");
    expect(opts.audio).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: false,
      restrictOwnAudio: true,
    });

    const rawLoopback = buildMicConstraints(RAW_LOOPBACK_MIC_DSP, "pw-loopback");
    expect(rawLoopback).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { exact: "pw-loopback" },
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
    });
  });
});
