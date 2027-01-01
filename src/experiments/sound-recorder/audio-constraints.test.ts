import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DISPLAY_OPTIONS,
  DEFAULT_MIC_CONSTRAINTS,
  applyMicConstraintsWithFallback,
  buildDisplayMediaOptions,
  buildMicTrackConstraints,
  parseEchoCancellationValue,
  type TrackLike,
} from "./audio-constraints";

describe("audio-constraints", () => {
  it("parses echoCancellation modes with optional boolean fallback", () => {
    expect(parseEchoCancellationValue("false")).toBe(false);
    expect(parseEchoCancellationValue("true")).toBe(true);
    expect(parseEchoCancellationValue("remote-only")).toBe("remote-only");
    expect(parseEchoCancellationValue("all")).toBe("all");
    expect(parseEchoCancellationValue("remote-only", true)).toBe(true);
    expect(parseEchoCancellationValue("all", true)).toBe(true);
  });

  it("builds full microphone MediaTrackConstraints including modern DSP and format fields", () => {
    const built = buildMicTrackConstraints({
      ...DEFAULT_MIC_CONSTRAINTS,
      deviceId: "mic-usb-1",
      echoCancellation: "remote-only",
      noiseSuppression: true,
      autoGainControl: false,
      voiceIsolation: true,
      channelCount: 2,
      sampleRate: 48000,
      sampleSize: 24,
      latency: 0.01,
    }) as Record<string, unknown>;

    expect(built).toEqual({
      deviceId: { exact: "mic-usb-1" },
      echoCancellation: "remote-only",
      noiseSuppression: true,
      autoGainControl: false,
      voiceIsolation: true,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      sampleSize: { ideal: 24 },
      latency: { ideal: 0.01 },
    });
  });

  it("omits constraints marked unsupported in supported map", () => {
    const built = buildMicTrackConstraints(
      {
        ...DEFAULT_MIC_CONSTRAINTS,
        voiceIsolation: true,
        latency: 0.02,
      },
      {
        supported: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          voiceIsolation: false,
          latency: false,
        },
      },
    ) as Record<string, unknown>;

    expect(built.voiceIsolation).toBeUndefined();
    expect(built.latency).toBeUndefined();
    expect(built.echoCancellation).toBe(false);
  });

  it("builds getDisplayMedia options with video:true, audio picker flags, and clean raw audio DSP", () => {
    const built = buildDisplayMediaOptions({
      ...DEFAULT_DISPLAY_OPTIONS,
      systemAudio: "include",
      windowAudio: "system",
      suppressLocalAudioPlayback: true,
      restrictOwnAudio: true,
      selfBrowserSurface: "exclude",
      preferCurrentTab: true,
    });

    expect(built).toEqual({
      video: true,
      audio: {
        suppressLocalAudioPlayback: true,
        restrictOwnAudio: true,
        autoGainControl: false,
        noiseSuppression: false,
        echoCancellation: false,
      },
      systemAudio: "include",
      windowAudio: "system",
      selfBrowserSurface: "exclude",
      preferCurrentTab: true,
    });
  });

  it("falls back to boolean echoCancellation when browser rejects string enum", async () => {
    const applyConstraints = vi
      .fn<(c?: MediaTrackConstraints) => Promise<void>>()
      .mockRejectedValueOnce(new TypeError("Failed to read 'echoCancellation'"))
      .mockResolvedValueOnce(undefined);

    const mockTrack: TrackLike = {
      applyConstraints,
      getSettings: () => ({ echoCancellation: true, noiseSuppression: false, autoGainControl: false }),
    };

    const result = await applyMicConstraintsWithFallback(mockTrack, {
      ...DEFAULT_MIC_CONSTRAINTS,
      echoCancellation: "remote-only",
    });

    expect(applyConstraints).toHaveBeenCalledTimes(2);
    expect((applyConstraints.mock.calls[0][0] as Record<string, unknown>).echoCancellation).toBe("remote-only");
    expect((applyConstraints.mock.calls[1][0] as Record<string, unknown>).echoCancellation).toBe(true);
    expect(result.warning).toContain('echoCancellation="remote-only"');
    expect(result.appliedSettings.echoCancellation).toBe(true);
  });

  it("falls back to core constraints when extended keys like voiceIsolation are rejected", async () => {
    const applyConstraints = vi
      .fn<(c?: MediaTrackConstraints) => Promise<void>>()
      .mockRejectedValueOnce(new Error("voiceIsolation unsupported"))
      .mockResolvedValueOnce(undefined);

    const mockTrack: TrackLike = {
      applyConstraints,
      getSettings: () => ({ echoCancellation: false, noiseSuppression: true }),
    };

    const result = await applyMicConstraintsWithFallback(mockTrack, {
      ...DEFAULT_MIC_CONSTRAINTS,
      noiseSuppression: true,
      voiceIsolation: true,
      latency: 0.01,
    });

    expect(applyConstraints).toHaveBeenCalledTimes(2);
    expect((applyConstraints.mock.calls[1][0] as Record<string, unknown>).voiceIsolation).toBeUndefined();
    expect((applyConstraints.mock.calls[1][0] as Record<string, unknown>).latency).toBeUndefined();
    expect(result.warning).toContain("core DSP constraints");
  });
});
