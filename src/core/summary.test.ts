import { describe, expect, it } from "vitest";
import { DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./screen-options";
import { formatSourceKindLabel, formatSourceSummary } from "./summary";
import type { AudioSourceState, CameraSourceState, ScreenSourceState } from "./types";

describe("formatSourceSummary", () => {
  it("formats concise human-readable camera, screen, mic, and system-audio row summaries", () => {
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
      requestPtz: false,
      width: 1920,
      height: 1080,
      frameRate: 60,
      droppedFrames: 0,
      pausePreviewOnRec: true,
      videoMimeType: "video/webm;codecs=vp9,opus",
      videoBitsPerSecond: 12_000_000,
      transform: { flipH: true, flipV: false, rotation: 90 },
      transformMode: "raw",
      controls: { focusMode: "manual", colorTemperature: 5400 },
      photoCapabilities: null,
      photoSettings: {},
      photoFormat: "image/jpeg",
      photoQuality: 0.92,
      photoApplyTransform: true,
      photoEngine: "auto",
      lastSnapAt: null,
    };
    expect(formatSourceSummary(cam)).toBe("1920×1080 · 60 fps · H 90° · Preview paused on rec · Focus: manual · 5400K");
    expect(formatSourceSummary({ ...cam, droppedFrames: 5, controls: { focusMode: "continuous" } })).toContain("5 dropped");
    expect(formatSourceSummary({ ...cam, controls: { focusMode: "continuous" } })).toContain("Focus: auto");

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
      pausePreviewOnRec: false,
      captureOptions: DEFAULT_SCREEN_CAPTURE_OPTIONS,
      videoMimeType: "video/webm;codecs=vp9,opus",
      videoBitsPerSecond: 12_000_000,
      contentHint: "text",
      transform: { flipH: false, flipV: false, rotation: 0 },
      transformMode: "raw",
      photoFormat: "image/png",
      zoomLevel: null,
      canControlZoom: false,
    };
    expect(formatSourceSummary(scr)).toBe("Window · 2560×1440 · 60 fps · Optimize: text");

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
      audioEngine: "wav-16",
      audioMimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 192_000,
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
    expect(formatSourceSummary(mic)).toBe("-12.3 dB · 48 kHz · Mono · WAV 16-bit · Noise filter · Echo cancel · Voice isolation · 2 clip");

    const silentSys: AudioSourceState = { ...mic, kind: "system-audio", muted: true, clipCount: 0, peakDb: -96, channelCount: 2 };
    expect(formatSourceSummary(silentSys)).toBe("-∞ dB · 48 kHz · Stereo · WAV 16-bit · Muted");

    expect(formatSourceKindLabel("camera")).toBe("Camera");
    expect(formatSourceKindLabel("screen")).toBe("Screen");
    expect(formatSourceKindLabel("mic")).toBe("Mic");
    expect(formatSourceKindLabel("system-audio")).toBe("System audio");
  });
});
