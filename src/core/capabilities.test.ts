import { describe, expect, it } from "vitest";
import { probeEnvironmentCapabilities, stripAudioCodecFromMime } from "./capabilities";

describe("probeEnvironmentCapabilities", () => {
  it("preserves `this` binding on mediaDevices.getSupportedConstraints and MediaRecorder.isTypeSupported", () => {
    const mediaDevices = {
      getUserMedia: () => Promise.resolve(),
      getDisplayMedia: () => Promise.resolve(),
      getSupportedConstraints(this: unknown) {
        if (this !== mediaDevices) throw new TypeError("Illegal invocation");
        return { focusMode: true, echoCancellation: true, displaySurface: true };
      },
    };
    const mediaRecorder = {
      isTypeSupported(this: unknown, mime: string) {
        if (this !== mediaRecorder) throw new TypeError("Illegal invocation");
        return mime === "video/webm;codecs=vp9,opus" || mime === "audio/webm;codecs=opus";
      },
    };

    const caps = probeEnvironmentCapabilities({
      mediaDevices,
      mediaRecorder,
      imageCapture: class FakeImageCapture {},
      captureController: class FakeCaptureController {},
      audioWorklet: class FakeAudioWorklet {},
      showDirectoryPicker: () => Promise.resolve(),
    });

    expect(caps.getUserMedia).toBe(true);
    expect(caps.getDisplayMedia).toBe(true);
    expect(caps.imageCapture).toBe(true);
    expect(caps.showDirectoryPicker).toBe(true);
    expect(caps.supportedConstraints.focusMode).toBe(true);
    expect(caps.videoMimeTypes).toEqual(["video/webm;codecs=vp9,opus"]);
    expect(caps.audioMimeTypes).toEqual(["audio/webm;codecs=opus"]);
  });

  it("strips audio codec tokens cleanly for video-only tracks", () => {
    expect(stripAudioCodecFromMime("video/webm;codecs=vp9,opus")).toBe("video/webm;codecs=vp9");
    expect(stripAudioCodecFromMime("video/mp4;codecs=avc1.640028,mp4a.40.2")).toBe("video/mp4;codecs=avc1.640028");
    expect(stripAudioCodecFromMime("video/webm;codecs=av01,opus", () => false)).toBe("video/webm;codecs=av01,opus");
  });
});
