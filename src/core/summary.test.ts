import { describe, expect, it } from "vitest";
import { formatSourceSummary } from "./summary";
import type { AudioSourceState, CameraSourceState, ScreenSourceState } from "./types";

describe("formatSourceSummary", () => {
  it("formats camera, screen, mic, and system-audio compact row summaries", () => {
    const cam: CameraSourceState = {
      id: "c1",
      kind: "camera",
      label: "Face",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      deviceId: "d1",
      width: 1920,
      height: 1080,
      frameRate: 60,
      droppedFrames: 0,
      formatPresetId: "1080p60",
      transform: { flipH: true, flipV: false, rotation: 90 },
      transformMode: "raw",
      controls: { focusMode: "manual", colorTemperature: 5400 },
      photoCapabilities: null,
      photoSettings: {},
      photoFormat: "image/png",
      photoQuality: 0.92,
      photoApplyTransform: true,
      photoEngine: "auto",
      lastSnapAt: null,
    };
    expect(formatSourceSummary(cam)).toBe("1920×1080 · 60fps · 0 drop · raw · tx:H 90° · foc:manual · 5400K");

    const scr: ScreenSourceState = {
      id: "s1",
      kind: "screen",
      label: "IDE",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      displaySurface: "window",
      width: 2560,
      height: 1440,
      frameRate: 60,
      droppedFrames: 0,
      hasAudioTrack: true,
      audioMode: "split",
      contentHint: "text",
      transform: { flipH: false, flipV: false, rotation: 0 },
      transformMode: "raw",
      zoomLevel: null,
      canControlZoom: false,
    };
    expect(formatSourceSummary(scr)).toBe("window · 2560×1440 · 60fps · audio:split · hint:text");

    const mic: AudioSourceState = {
      id: "m1",
      kind: "mic",
      label: "Mic",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      deviceId: "m1",
      sampleRate: 48000,
      channelCount: 1,
      muted: false,
      gain: 1,
      recordProcessedGain: false,
      monitorEnabled: false,
      monitorSinkId: "",
      dsp: {
        echoCancellation: "remote-only",
        noiseSuppression: true,
        autoGainControl: false,
        voiceIsolation: true,
        channelCount: "auto",
        sampleRate: "auto",
      },
      clipCount: 2,
      peakDb: -12.34,
      rmsDb: -18,
    };
    expect(formatSourceSummary(mic)).toBe("-12.3 dB · 48kHz · 1ch · NR · AEC:remote-only · VI · 2 clip");

    const silentSys: AudioSourceState = { ...mic, kind: "system-audio", muted: true, clipCount: 0, peakDb: -96, channelCount: 2 };
    expect(formatSourceSummary(silentSys)).toBe("-∞ dB · 48kHz · 2ch · MUTED");
  });
});
