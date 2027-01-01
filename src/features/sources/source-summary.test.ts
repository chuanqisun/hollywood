import { describe, expect, it } from "vitest";
import { toggleExpandedId } from "./source-list.component";
import { formatSourceSummary } from "./source-summary";
import { IDENTITY_TRANSFORM } from "./shared/transform";
import type { AudioSourceState, CameraSourceState, ScreenSourceState } from "./types";

describe("source list accordion & source summaries", () => {
  it("implements single-open accordion by default and multi-open when enabled", () => {
    let open: readonly string[] = [];
    open = toggleExpandedId(open, "a", false);
    expect(open).toEqual(["a"]);

    open = toggleExpandedId(open, "b", false);
    expect(open).toEqual(["b"]);

    open = toggleExpandedId(open, "c", true);
    expect(open).toEqual(["b", "c"]);

    open = toggleExpandedId(open, "b", false);
    expect(open).toEqual(["c"]);
  });

  it("summarizes camera, screen, and audio telemetry + active flags accurately", () => {
    const cam: CameraSourceState = {
      id: "cam-1",
      kind: "camera",
      label: "Brio",
      hardwareLabel: "Brio",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      hasCustomPrefs: false,
      deviceId: "d1",
      requestPtz: false,
      width: 1920,
      height: 1080,
      frameRate: 60,
      pausePreviewOnRec: true,
      videoMimeType: "video/webm",
      videoBitsPerSecond: 12_000_000,
      transform: { flipH: true, flipV: false, rotation: 90 },
      transformMode: "baked",
      controls: { focusMode: "manual", colorTemperature: 5200 },
      photoCapabilities: null,
      photoSettings: {},
      photoFormat: "image/jpeg",
      photoApplyTransform: true,
      photoEngine: "auto",
    };

    const camSummary = formatSourceSummary(cam, { width: 1920, height: 1080, droppedFrames: 3 });
    expect(camSummary).toContain("1920×1080");
    expect(camSummary).toContain("60 fps");
    expect(camSummary).toContain("3 dropped");
    expect(camSummary).toContain("5200K");

    const screen: ScreenSourceState = {
      id: "scr-1",
      kind: "screen",
      label: "IDE",
      hardwareLabel: "IDE",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      hasCustomPrefs: false,
      displaySurface: "window",
      width: 2560,
      height: 1440,
      frameRate: 60,
      pausePreviewOnRec: false,
      videoMimeType: "video/webm",
      videoBitsPerSecond: 12_000_000,
      contentHint: "text",
      transform: IDENTITY_TRANSFORM,
      transformMode: "raw",
      photoFormat: "image/png",
      zoomLevel: null,
      canControlZoom: false,
    };
    expect(formatSourceSummary(screen)).toContain("2560×1440");

    const mic: AudioSourceState = {
      id: "mic-1",
      kind: "mic",
      label: "Desk Mic",
      hardwareLabel: "Desk Mic",
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: null,
      rawSettings: null,
      hasCustomPrefs: false,
      deviceId: "m1",
      sampleRate: 48000,
      channelCount: 2,
      muted: true,
      gain: 1,
      recordProcessedGain: false,
      monitorEnabled: false,
      monitorSinkId: "",
      audioEngine: "wav-32f",
      audioMimeType: "audio/webm",
      audioBitsPerSecond: 192_000,
      dsp: { echoCancellation: "false", noiseSuppression: false, autoGainControl: false, voiceIsolation: false, channelCount: 2, sampleRate: 48000 },
    };
    const micSummary = formatSourceSummary(mic, undefined, { rmsDb: -18, peakDb: -6.5, clipCount: 2 });
    expect(micSummary).toContain("-6.5 dB");
    expect(micSummary).toContain("48 kHz");
    expect(micSummary).toContain("2 clip");
  });
});
