import { describe, expect, it } from "vitest";
import {
  PROBED_AUDIO_CODECS,
  PROBED_DISPLAY_CONSTRAINTS,
  PROBED_VIDEO_CODECS,
  probeCapabilities,
  resolveFileExtension,
  selectPreferredAudioMimeType,
  selectPreferredVideoMimeType,
  stripAudioCodecFromVideoMime,
} from "./capabilities";
import type { CaptureControllerConstructorLike } from "./types";

describe("probeCapabilities", () => {
  it("reports full capability matrix on a modern Chromium-like environment", () => {
    class FakeCaptureController {
      get zoomLevel(): number {
        return 100;
      }
      setFocusBehavior(): void {}
      increaseZoomLevel(): Promise<void> {
        return Promise.resolve();
      }
      decreaseZoomLevel(): Promise<void> {
        return Promise.resolve();
      }
      resetZoomLevel(): Promise<void> {
        return Promise.resolve();
      }
      getSupportedZoomLevels(): number[] {
        return [50, 100, 200];
      }
      forwardWheel(): Promise<void> {
        return Promise.resolve();
      }
    }

    const supportedMimes = new Set([
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "audio/webm;codecs=opus",
    ]);

    const report = probeCapabilities({
      mediaDevices: {
        getDisplayMedia: () => Promise.resolve(),
        getSupportedConstraints: () => ({
          displaySurface: true,
          cursor: true,
          logicalSurface: true,
          suppressLocalAudioPlayback: true,
          restrictOwnAudio: true,
          frameRate: true,
          width: true,
          height: true,
          resizeMode: true,
        }),
      },
      captureControllerCtor: FakeCaptureController as unknown as CaptureControllerConstructorLike,
      cropTarget: { fromElement: () => Promise.resolve({}) },
      restrictionTarget: { fromElement: () => Promise.resolve({}) },
      mediaRecorderIsTypeSupported: (mime) => supportedMimes.has(mime),
      videoEncoder: class FakeVideoEncoder {},
      showDirectoryPicker: () => Promise.resolve({}),
      storageGetDirectory: () => Promise.resolve({}),
    });

    expect(report.getDisplayMedia).toBe(true);
    expect(report.captureController).toEqual({
      supported: true,
      setFocusBehavior: true,
      increaseZoomLevel: true,
      decreaseZoomLevel: true,
      resetZoomLevel: true,
      getSupportedZoomLevels: true,
      forwardWheel: true,
      zoomLevel: true,
    });
    expect(report.regionCapture).toBe(true);
    expect(report.elementCapture).toBe(true);
    expect(report.webCodecsVideoEncoder).toBe(true);
    expect(report.showDirectoryPicker).toBe(true);
    expect(report.opfs).toBe(true);

    for (const key of PROBED_DISPLAY_CONSTRAINTS) {
      expect(report.supportedConstraints[key]).toBe(true);
    }

    expect(report.videoCodecs).toHaveLength(PROBED_VIDEO_CODECS.length);
    expect(report.audioCodecs).toHaveLength(PROBED_AUDIO_CODECS.length);
    expect(selectPreferredVideoMimeType(report.videoCodecs)).toBe("video/webm;codecs=vp9,opus");
    expect(selectPreferredAudioMimeType(report.audioCodecs)).toBe("audio/webm;codecs=opus");
  });

  it("handles missing APIs and throwing MediaRecorder.isTypeSupported gracefully", () => {
    const report = probeCapabilities({
      mediaRecorderIsTypeSupported: () => {
        throw new Error("boom");
      },
    });

    expect(report.getDisplayMedia).toBe(false);
    expect(report.captureController.supported).toBe(false);
    expect(report.captureController.forwardWheel).toBe(false);
    expect(report.regionCapture).toBe(false);
    expect(report.elementCapture).toBe(false);
    expect(report.showDirectoryPicker).toBe(false);
    expect(report.opfs).toBe(false);
    expect(selectPreferredVideoMimeType(report.videoCodecs)).toBe("");
    expect(selectPreferredAudioMimeType(report.audioCodecs)).toBe("");
  });

  it("preserves mediaDevices as `this` when calling getSupportedConstraints (avoids Illegal invocation)", () => {
    const mediaDevices = {
      getDisplayMedia: () => Promise.resolve(),
      getSupportedConstraints(this: unknown) {
        if (this !== mediaDevices) {
          throw new TypeError("Illegal invocation");
        }
        return { displaySurface: true, cursor: true };
      },
    };

    const report = probeCapabilities({ mediaDevices });

    expect(report.supportedConstraints.displaySurface).toBe(true);
    expect(report.supportedConstraints.cursor).toBe(true);
    expect(report.supportedConstraints.resizeMode).toBe(false);
  });
});

describe("MIME & file extension helpers", () => {
  it("strips audio codec tokens for video-only and split video tracks", () => {
    expect(stripAudioCodecFromVideoMime("video/webm;codecs=vp9,opus")).toBe("video/webm;codecs=vp9");
    expect(stripAudioCodecFromVideoMime("video/mp4;codecs=avc1.42E01E,mp4a.40.2")).toBe("video/mp4;codecs=avc1.42E01E");
    expect(stripAudioCodecFromVideoMime("video/webm")).toBe("video/webm");

    // Falls back to original if stripped variant is rejected by browser
    expect(stripAudioCodecFromVideoMime("video/webm;codecs=av01,opus", () => false)).toBe("video/webm;codecs=av01,opus");
    expect(stripAudioCodecFromVideoMime("video/webm;codecs=av01,opus", (m) => m === "video/webm;codecs=av01")).toBe("video/webm;codecs=av01");
  });

  it("resolves accurate file extensions for video, muxed, and split audio", () => {
    expect(resolveFileExtension("video/webm;codecs=vp9,opus", "muxed")).toBe("webm");
    expect(resolveFileExtension("audio/webm;codecs=opus", "audio")).toBe("webm");
    expect(resolveFileExtension("video/mp4;codecs=avc1.42E01E,mp4a.40.2", "muxed")).toBe("mp4");
    expect(resolveFileExtension("video/mp4;codecs=hvc1", "video")).toBe("mp4");
    expect(resolveFileExtension("audio/mp4;codecs=mp4a.40.2", "audio")).toBe("m4a");
    expect(resolveFileExtension("audio/ogg;codecs=opus", "audio")).toBe("ogg");
    expect(resolveFileExtension("video/x-matroska", "video")).toBe("mkv");
    expect(resolveFileExtension("", "video")).toBe("webm");
  });
});
