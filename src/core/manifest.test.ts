import { describe, expect, it } from "vitest";
import {
  buildPhotoFilename,
  buildSessionManifest,
  buildStemFilename,
  formatBytes,
  formatDuration,
  resolveMediaExtension,
  resolvePhotoExtension,
  sanitizeFilenamePart,
} from "./manifest";

describe("manifest & formatting utilities", () => {
  it("sanitizes filenames safely and resolves extensions", () => {
    expect(sanitizeFilenamePart("../../Face Cam (USB #1)")).toBe("face-cam-usb-1");
    expect(sanitizeFilenamePart("   ", "fallback")).toBe("fallback");
    expect(resolveMediaExtension("audio/wav", "audio")).toBe("wav");
    expect(resolveMediaExtension("video/mp4;codecs=avc1", "video")).toBe("mp4");
    expect(resolveMediaExtension("audio/mp4;codecs=mp4a.40.2", "audio")).toBe("m4a");
    expect(resolvePhotoExtension("image/jpeg")).toBe("jpg");
    expect(resolvePhotoExtension("image/webp")).toBe("webp");
    expect(resolvePhotoExtension("image/png")).toBe("png");
  });

  it("builds stem and photo filenames and session manifests", () => {
    expect(buildStemFilename("20270101-120000", "Desk Mic", "audio", "audio/wav")).toBe("20270101-120000_desk-mic.wav");
    expect(buildPhotoFilename("Overhead Cam", "image/jpeg", new Date(2027, 0, 1, 9, 5, 3))).toBe("20270101-090503_overhead-cam.jpg");

    const manifest = buildSessionManifest({
      sessionId: "s1",
      startedAtIso: "2027-01-01T00:00:00.000Z",
      endedAtIso: "2027-01-01T00:01:05.000Z",
      durationMs: 65_000,
      stems: [
        {
          id: "1",
          sessionId: "s1",
          sourceId: "cam1",
          sourceKind: "camera",
          sourceLabel: "Cam A",
          trackKind: "video",
          filename: "s1_cam-a.webm",
          mimeType: "video/webm",
          sizeBytes: 1024 * 1024,
          durationMs: 65_000,
          savedToDisk: false,
          opfsPath: "takes/s1/s1_cam-a.webm",
          objectUrl: "blob:1",
          transform: { flipH: true, flipV: false, rotation: 0 },
          transformMode: "raw",
          ffmpegFilter: "hflip",
          width: 1920,
          height: 1080,
        },
      ],
    });

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.stems[0].transform?.ffmpegFilter).toBe("hflip");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatDuration(3661_000)).toBe("01:01:01");
  });
});
