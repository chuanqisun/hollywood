import { describe, expect, it } from "vitest";
import { PROBED_AUDIO_CONSTRAINTS, PROBED_MIME_TYPES, getDefaultSupportedMimeType, probeCapabilities, type ProbeEnvironment } from "./capabilities-probe";

describe("capabilities-probe", () => {
  it("reports full capabilities in a modern Chromium-like environment", () => {
    const env: ProbeEnvironment = {
      mediaDevices: {
        getSupportedConstraints: () => Object.fromEntries(PROBED_AUDIO_CONSTRAINTS.map((key) => [key, true])),
        selectAudioOutput: () => Promise.resolve(),
        getDisplayMedia: () => Promise.resolve(),
      },
      mediaRecorder: {
        isTypeSupported: (mime) => mime.startsWith("audio/webm") || mime.startsWith("audio/mp4"),
      },
      audioContextCtor: { prototype: { setSinkId: () => Promise.resolve() } },
      audioWorkletCtor: function AudioWorkletMock() {},
      htmlMediaElementCtor: { prototype: { setSinkId: () => Promise.resolve() } },
      showDirectoryPicker: () => Promise.resolve(),
      storageGetDirectory: () => Promise.resolve(),
      audioEncoderCtor: function AudioEncoderMock() {},
    };

    const report = probeCapabilities(env);

    for (const key of PROBED_AUDIO_CONSTRAINTS) {
      expect(report.supportedConstraints[key]).toBe(true);
    }
    expect(report.mimeTypes).toHaveLength(PROBED_MIME_TYPES.length);
    expect(report.mimeTypes.find((m) => m.mimeType === "audio/webm;codecs=opus")?.supported).toBe(true);
    expect(report.mimeTypes.find((m) => m.mimeType === "audio/ogg;codecs=opus")?.supported).toBe(false);
    expect(report.apis).toEqual({
      audioContext: true,
      audioWorklet: true,
      audioContextSetSinkId: true,
      htmlMediaElementSetSinkId: true,
      selectAudioOutput: true,
      showDirectoryPicker: true,
      opfs: true,
      audioEncoder: true,
      mediaRecorder: true,
      getDisplayMedia: true,
    });
    expect(getDefaultSupportedMimeType(report)).toBe("audio/webm;codecs=opus");
  });

  it("handles missing or throwing browser APIs gracefully", () => {
    const env: ProbeEnvironment = {
      mediaDevices: {
        getSupportedConstraints: () => {
          throw new Error("blocked");
        },
      },
      mediaRecorder: {
        isTypeSupported: () => false,
      },
    };

    const report = probeCapabilities(env);

    for (const key of PROBED_AUDIO_CONSTRAINTS) {
      expect(report.supportedConstraints[key]).toBe(false);
    }
    expect(report.mimeTypes.every((m) => !m.supported)).toBe(true);
    expect(report.apis.audioContext).toBe(false);
    expect(report.apis.showDirectoryPicker).toBe(false);
    expect(report.apis.selectAudioOutput).toBe(false);
    expect(getDefaultSupportedMimeType(report)).toBe("");
  });
});
