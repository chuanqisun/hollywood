import { describe, expect, it } from "vitest";
import { buildArtifactFilename, buildSessionManifest, formatBytes, formatDurationMs, formatSessionTimestamp, sanitizeFilename } from "./manifest";

describe("filename sanitization & builders", () => {
  it("sanitizes unsafe path characters, unicode accents, whitespace, and long names", () => {
    expect(sanitizeFilename("Monitor #1 — Main (4K)")).toBe("monitor-1-main-4k");
    expect(sanitizeFilename("../../../etc/passwd")).toBe("etc-passwd");
    expect(sanitizeFilename("Café Résumé Tab")).toBe("cafe-resume-tab");
    expect(sanitizeFilename("my_screen_1")).toBe("my_screen_1");
    expect(sanitizeFilename("   ---___   ", "fallback-name")).toBe("fallback-name");
    expect(sanitizeFilename("!!!///...", "surface-01")).toBe("surface-01");
    expect(sanitizeFilename("a".repeat(100)).length).toBe(64);
  });

  it("formats UTC session timestamps and constructs multi-surface/split-audio filenames", () => {
    const stamp = formatSessionTimestamp(new Date("2026-12-31T08:05:09.000Z"));
    expect(stamp).toBe("20261231-080509");

    expect(
      buildArtifactFilename({
        sessionStamp: stamp,
        surfaceLabel: "Primary Monitor",
        surfaceIndex: 0,
        kind: "muxed",
        extension: "webm",
      }),
    ).toBe("20261231-080509_01_primary-monitor_muxed.webm");

    expect(
      buildArtifactFilename({
        sessionStamp: stamp,
        surfaceLabel: "VS Code Window",
        surfaceIndex: 1,
        kind: "video",
        extension: ".mp4",
      }),
    ).toBe("20261231-080509_02_vs-code-window_video.mp4");

    expect(
      buildArtifactFilename({
        sessionStamp: stamp,
        surfaceLabel: "VS Code Window",
        surfaceIndex: 1,
        kind: "audio",
        extension: "webm",
      }),
    ).toBe("20261231-080509_02_vs-code-window_audio.webm");
  });
});

describe("buildSessionManifest", () => {
  it("generates a complete schemaVersion 1 manifest for parallel multi-surface & split-audio sessions", () => {
    const manifest = buildSessionManifest({
      sessionId: "rec-20261231-080509",
      startedAtIso: "2026-12-31T08:05:09.000Z",
      stoppedAtIso: "2026-12-31T08:06:09.500Z",
      durationMs: 60500.4,
      recorderConfig: {
        videoMimeType: "video/webm;codecs=vp9,opus",
        audioMimeType: "audio/webm;codecs=opus",
        videoBitsPerSecond: 10_000_000,
        timesliceMs: 1000,
      },
      userAgent: "TestAgent/1.0",
      surfaces: [
        {
          surfaceId: "surf-1",
          label: "Monitor 1",
          displaySurface: "monitor",
          width: 2560,
          height: 1440,
          frameRate: 60,
          hasAudio: true,
          audioMode: "muxed",
          contentHint: "detail",
          transform: { flipH: false, flipV: false, rotate: 90 },
          transformMode: "raw",
          ffmpegFilter: "transpose=1",
          droppedFrames: 2,
          totalFrames: 3600,
          endedEarly: false,
        },
        {
          surfaceId: "surf-2",
          label: "Browser Tab",
          displaySurface: "browser",
          width: 1280,
          height: 720,
          frameRate: 30,
          hasAudio: true,
          audioMode: "split",
          contentHint: "text",
          transform: { flipH: true, flipV: false, rotate: 0 },
          transformMode: "baked",
          ffmpegFilter: null,
          droppedFrames: 0,
          totalFrames: 900,
          endedEarly: true,
        },
      ],
      files: [
        {
          filename: "20261231-080509_01_monitor-1_muxed.webm",
          surfaceId: "surf-1",
          surfaceLabel: "Monitor 1",
          kind: "muxed",
          mimeType: "video/webm;codecs=vp9,opus",
          sizeBytes: 24_000_000,
          durationMs: 60500,
          savedToDisk: true,
          transformMode: "raw",
          ffmpegFilter: "transpose=1",
        },
        {
          filename: "20261231-080509_02_browser-tab_video.webm",
          surfaceId: "surf-2",
          surfaceLabel: "Browser Tab",
          kind: "video",
          mimeType: "video/webm;codecs=vp9",
          sizeBytes: 8_000_000,
          durationMs: 30000,
          savedToDisk: true,
          transformMode: "baked",
          ffmpegFilter: null,
        },
        {
          filename: "20261231-080509_02_browser-tab_audio.webm",
          surfaceId: "surf-2",
          surfaceLabel: "Browser Tab",
          kind: "audio",
          mimeType: "audio/webm;codecs=opus",
          sizeBytes: 480_000,
          durationMs: 30000,
          savedToDisk: true,
          transformMode: "baked",
          ffmpegFilter: null,
        },
      ],
    });

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.durationMs).toBe(60500);
    expect(manifest.surfaces).toHaveLength(2);
    expect(manifest.files).toHaveLength(3);
    expect(manifest.surfaces[0].ffmpegFilter).toBe("transpose=1");
    expect(manifest.surfaces[1].audioMode).toBe("split");
    expect(manifest.surfaces[1].endedEarly).toBe(true);
    expect(manifest.files.filter((f) => f.surfaceId === "surf-2").map((f) => f.kind)).toEqual(["video", "audio"]);
  });
});

describe("formatting utilities", () => {
  it("formats byte sizes and durations cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12.0 MB");

    expect(formatDurationMs(0)).toBe("00:00.0");
    expect(formatDurationMs(65_400)).toBe("01:05.4");
    expect(formatDurationMs(3_661_200)).toBe("1:01:01.2");
  });
});
