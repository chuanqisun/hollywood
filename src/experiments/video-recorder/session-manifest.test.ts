import { describe, expect, it } from "vitest";
import type { RecordedClip } from "./camera-types";
import { buildClipFilename, buildSessionManifest, formatBytes, formatDuration, formatTimestampForFilename, sanitizeFilenamePart } from "./session-manifest";

describe("session-manifest", () => {
  it("sanitizes arbitrary webcam labels into safe filesystem slugs", () => {
    expect(sanitizeFilenamePart("Logitech BRIO 4K (046d:085e)")).toBe("logitech-brio-4k-046d-085e");
    expect(sanitizeFilenamePart("Café / Front:Cam #1*")).toBe("cafe-front-cam-1");
    expect(sanitizeFilenamePart("   ---   ", "cam1")).toBe("cam1");
    expect(sanitizeFilenamePart("", "fallback")).toBe("fallback");

    const veryLong = "A".repeat(80);
    const slug = sanitizeFilenamePart(veryLong);
    expect(slug.length).toBeLessThanOrEqual(42);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("builds deterministic clip filenames with proper extensions", () => {
    const ts = formatTimestampForFilename(new Date("2026-12-31T21:50:15.420Z"));
    expect(ts).toBe("2026-12-31T21-50-15Z");

    expect(
      buildClipFilename({
        sessionTimestamp: ts,
        cameraIndex: 1,
        cameraLabel: "Sony ZV-E10 (USB Video)",
        mimeType: "video/webm;codecs=vp9",
        transformMode: "raw",
      }),
    ).toBe("2026-12-31T21-50-15Z_cam1_sony-zv-e10-usb-video_raw.webm");

    expect(
      buildClipFilename({
        sessionTimestamp: ts,
        cameraIndex: 2,
        cameraLabel: "Overhead Cam / Desk",
        mimeType: "video/mp4;codecs=avc1.640028",
        transformMode: "baked",
      }),
    ).toBe("2026-12-31T21-50-15Z_cam2_overhead-cam-desk_baked.mp4");
  });

  it("builds session-manifest.json with clip transform metadata and ffmpeg hints", () => {
    const clips: readonly RecordedClip[] = [
      {
        id: "clip-1",
        sessionId: "session-1",
        cameraId: "cam-1",
        cameraLabel: "Main Cam",
        filename: "2026-12-31T21-50-15Z_cam1_main-cam_raw.webm",
        mimeType: "video/webm;codecs=vp9",
        sizeBytes: 4_500_000,
        durationMs: 12_300,
        width: 1920,
        height: 1080,
        frameRate: 30,
        recordedAtIso: "2026-12-31T21:50:27.000Z",
        transform: { flipH: true, flipV: false, rotationDeg: 90 },
        transformMode: "raw",
        ffmpegFilter: "hflip,transpose=1",
        hasAudio: false,
        savedToFolder: true,
        objectUrl: "blob:http://localhost/1",
        blob: null,
        cameraSettingsSnapshot: { width: 1920, height: 1080, frameRate: 30, focusMode: "manual" },
      },
      {
        id: "clip-2",
        sessionId: "session-1",
        cameraId: "cam-2",
        cameraLabel: "Overhead Cam",
        filename: "2026-12-31T21-50-15Z_cam2_overhead-cam_baked.mp4",
        mimeType: "video/mp4;codecs=avc1.640028",
        sizeBytes: 6_200_000,
        durationMs: 12_300,
        width: 1080,
        height: 1920,
        frameRate: 30,
        recordedAtIso: "2026-12-31T21:50:27.000Z",
        transform: { flipH: false, flipV: false, rotationDeg: 90 },
        transformMode: "baked",
        ffmpegFilter: null,
        hasAudio: true,
        savedToFolder: true,
        objectUrl: null,
        blob: null,
        cameraSettingsSnapshot: { width: 1920, height: 1080, frameRate: 30 },
      },
    ];

    const manifest = buildSessionManifest({
      sessionId: "session-1",
      createdAtIso: "2026-12-31T21:50:27.000Z",
      storageMode: "folder",
      folderName: "studio-takes",
      recordingSettings: {
        mimeType: "video/webm;codecs=vp9",
        videoBitsPerSecond: 12_000_000,
        timesliceMs: 1000,
      },
      clips,
    });

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.storageMode).toBe("folder");
    expect(manifest.folderName).toBe("studio-takes");
    expect(manifest.clips).toHaveLength(2);
    expect(manifest.clips[0].ffmpegFilter).toBe("hflip,transpose=1");
    expect(manifest.clips[0].transformMode).toBe("raw");
    expect(manifest.clips[1].ffmpegFilter).toBeNull();
    expect(manifest.clips[1].transformMode).toBe("baked");
    expect(manifest.clips[1].width).toBe(1080);
    expect(manifest.clips[1].height).toBe(1920);
    // Ensure non-serializable browser runtime fields (blob, objectUrl) are excluded from manifest JSON
    expect("blob" in manifest.clips[0]).toBe(false);
    expect("objectUrl" in manifest.clips[0]).toBe(false);
  });

  it("formats byte sizes and recording durations cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(12_582_912)).toBe("12.0 MB");

    expect(formatDuration(0)).toBe("00:00.0");
    expect(formatDuration(65_450)).toBe("01:05.4");
    expect(formatDuration(3_661_900)).toBe("01:01:01.9");
  });
});
