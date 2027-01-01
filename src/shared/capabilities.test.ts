import { describe, expect, it } from "vitest";
import { probeEnvironmentCapabilities, stripAudioCodecFromMime } from "./capabilities";

describe("capabilities", () => {
  it("probes supported APIs and filters supported video/audio MIME types", () => {
    const caps = probeEnvironmentCapabilities({
      mediaDevices: {
        getDisplayMedia: () => Promise.resolve(),
        selectAudioOutput: () => Promise.resolve(),
      },
      mediaRecorder: {
        isTypeSupported: (mime) => mime === "video/webm;codecs=vp9,opus" || mime === "audio/webm;codecs=opus",
      },
      audioContextProto: { setSinkId: () => Promise.resolve() },
      showDirectoryPicker: () => Promise.resolve(),
    });

    expect(caps.getDisplayMedia).toBe(true);
    expect(caps.setSinkId).toBe(true);
    expect(caps.selectAudioOutput).toBe(true);
    expect(caps.showDirectoryPicker).toBe(true);
    expect(caps.videoMimeTypes).toEqual(["video/webm;codecs=vp9,opus"]);
    expect(caps.audioMimeTypes).toEqual(["audio/webm;codecs=opus"]);
  });

  it("strips audio codecs from muxed video MIME types while falling back if unsupported", () => {
    expect(stripAudioCodecFromMime("video/webm;codecs=vp9,opus")).toBe("video/webm;codecs=vp9");
    expect(stripAudioCodecFromMime("video/mp4;codecs=avc1.640028,mp4a.40.2")).toBe("video/mp4;codecs=avc1.640028");
    expect(stripAudioCodecFromMime("video/webm;codecs=vp9,opus", (m) => m === "video/webm;codecs=vp9")).toBe("video/webm;codecs=vp9");
    expect(stripAudioCodecFromMime("video/webm;codecs=vp9,opus", () => false)).toBe("video/webm;codecs=vp9,opus");
    expect(stripAudioCodecFromMime("video/webm")).toBe("video/webm");
  });
});
