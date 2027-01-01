import { describe, expect, it } from "vitest";
import {
  PROBED_CONSTRAINT_KEYS,
  PROBED_VIDEO_CODECS,
  deriveFileExtension,
  pickDefaultMimeType,
  probeCodecs,
  probeEnvironment,
  probeSupportedConstraints,
} from "./api-probe";

describe("api-probe", () => {
  it("derives mp4 and webm extensions cleanly from MIME types", () => {
    expect(deriveFileExtension("video/webm;codecs=vp9")).toBe("webm");
    expect(deriveFileExtension("video/webm;codecs=av01")).toBe("webm");
    expect(deriveFileExtension("video/webm")).toBe("webm");
    expect(deriveFileExtension("video/mp4;codecs=avc1.42E01E")).toBe("mp4");
    expect(deriveFileExtension("video/mp4;codecs=hvc1")).toBe("mp4");
    expect(deriveFileExtension("VIDEO/MP4")).toBe("mp4");
    expect(deriveFileExtension("")).toBe("webm");
  });

  it("probes all required video codecs and chooses preferred default MIME type", () => {
    const supported = new Set(["video/webm;codecs=vp8", "video/mp4;codecs=avc1.640028", "video/webm"]);
    const results = probeCodecs((mime) => supported.has(mime));

    expect(results).toHaveLength(PROBED_VIDEO_CODECS.length);
    expect(results.filter((r) => r.supported).map((r) => r.mimeType)).toEqual(["video/webm;codecs=vp8", "video/webm", "video/mp4;codecs=avc1.640028"]);

    // Prefers H.264 High MP4 over VP8 when VP9 is unavailable
    expect(pickDefaultMimeType(results)).toBe("video/mp4;codecs=avc1.640028");

    // Handles exceptions inside isTypeSupported gracefully
    const throwing = probeCodecs(() => {
      throw new Error("not allowed");
    });
    expect(throwing.every((r) => !r.supported)).toBe(true);
    expect(pickDefaultMimeType(throwing)).toBe("");
  });

  it("probes all 25 camera/video supported constraint keys", () => {
    expect(PROBED_CONSTRAINT_KEYS).toHaveLength(25);
    const entries = probeSupportedConstraints(() => ({
      width: true,
      height: true,
      frameRate: true,
      focusMode: true,
      pan: true,
      tilt: false,
      zoom: true,
    }));

    expect(entries).toHaveLength(25);
    const byKey = new Map(entries.map((e) => [e.key, e.supported]));
    expect(byKey.get("width")).toBe(true);
    expect(byKey.get("focusMode")).toBe(true);
    expect(byKey.get("pan")).toBe(true);
    expect(byKey.get("tilt")).toBe(false);
    expect(byKey.get("faceFraming")).toBe(false);
  });

  it("aggregates full environment probe including WebCodecs, FS Access, OPFS, and PTZ permissions", async () => {
    const result = await probeEnvironment({
      getSupportedConstraints: () => ({ width: true, height: true, zoom: true, torch: true }),
      isTypeSupported: (mime) => mime === "video/webm;codecs=vp9" || mime === "video/mp4;codecs=avc1.42E01E",
      hasVideoEncoder: true,
      hasMediaStreamTrackProcessor: true,
      hasShowDirectoryPicker: true,
      hasOpfs: true,
      hasRequestVideoFrameCallback: true,
      queryPtzPermission: async () => "granted",
    });

    expect(result.supportedConstraintCount).toBe(4);
    expect(result.supportedCodecs.map((c) => c.mimeType)).toEqual(["video/webm;codecs=vp9", "video/mp4;codecs=avc1.42E01E"]);
    expect(result.supportsShowDirectoryPicker).toBe(true);
    expect(result.ptzPermissionStatus).toBe("granted");
    expect(result.features.every((f) => f.supported)).toBe(true);

    const errored = await probeEnvironment({
      getSupportedConstraints: () => ({}),
      isTypeSupported: () => false,
      hasVideoEncoder: false,
      hasMediaStreamTrackProcessor: false,
      hasShowDirectoryPicker: false,
      hasOpfs: false,
      hasRequestVideoFrameCallback: false,
      queryPtzPermission: async () => {
        throw new Error("PTZ not supported");
      },
    });

    expect(errored.ptzPermissionStatus).toBe("error");
    expect(errored.ptzPermissionDetail).toContain("PTZ not supported");
    expect(errored.supportsShowDirectoryPicker).toBe(false);
  });
});
