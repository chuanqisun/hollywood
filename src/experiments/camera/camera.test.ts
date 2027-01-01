import { describe, expect, it, vi } from "vitest";
import {
  buildEffectivePhotoSettings,
  buildResetToAutoConstraints,
  buildTrackControlConstraint,
  buildVideoStreamConstraints,
  clampToRange,
  formatMaxPhotoResolution,
  getRangeStep,
  parsePhotoControls,
  parseRangeCapability,
  parseTrackControls,
  TRACK_CONTROL_DESCRIPTORS,
} from "./camera-capabilities";
import { probeCameraEnvironment, PROBED_CAMERA_CONSTRAINTS } from "./capability-probe";
import { runCaptureWithFallback, type EngineAttemptResult } from "./capture-pipeline";
import {
  buildBurstSchedule,
  buildGalleryManifest,
  buildPhotoFilename,
  formatByteSize,
  getExtensionForMimeType,
  sanitizeFilenameSegment,
} from "./capture-utils";
import {
  buildCssTransform,
  computePreviewFitScale,
  DEFAULT_TRANSFORM,
  drawTransformedSource,
  formatTransformSummary,
  getRotatedDimensions,
  isIdentityTransform,
  normalizeRotation,
  resetTransform,
  rotateTransform,
  toggleFlipH,
  toggleFlipV,
} from "./transform";
import type { CapturedPhoto, PhotoCapabilitiesLike, TrackCapabilitiesMap } from "./types";

describe("transform math", () => {
  it("detects identity transform and updates rotation/flips cleanly", () => {
    expect(isIdentityTransform(DEFAULT_TRANSFORM)).toBe(true);
    expect(formatTransformSummary(DEFAULT_TRANSFORM)).toBe("None");

    const r90 = rotateTransform(DEFAULT_TRANSFORM, 90);
    expect(r90.rotation).toBe(90);
    expect(isIdentityTransform(r90)).toBe(false);

    const r270 = rotateTransform(DEFAULT_TRANSFORM, -90);
    expect(r270.rotation).toBe(270);

    const wrapped = rotateTransform(r270, 90);
    expect(wrapped.rotation).toBe(0);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(-180)).toBe(180);

    const flipped = toggleFlipV(toggleFlipH(r90));
    expect(flipped).toEqual({ flipH: true, flipV: true, rotation: 90 });
    expect(formatTransformSummary(flipped)).toBe("90° · Flip H · Flip V");
    expect(resetTransform()).toEqual(DEFAULT_TRANSFORM);
  });

  it("swaps output dimensions on 90° and 270° rotations only", () => {
    expect(getRotatedDimensions(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(getRotatedDimensions(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
    expect(getRotatedDimensions(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
    expect(getRotatedDimensions(1920, 1080, 270)).toEqual({ width: 1080, height: 1920 });
  });

  it("computes preview fit scale without clipping on 90°/270° rotations", () => {
    expect(computePreviewFitScale(1920, 1080, 640, 360, 0)).toBe(1);
    expect(computePreviewFitScale(1920, 1080, 640, 360, 180)).toBe(1);

    // 16:9 video in 16:9 stage rotated 90° must scale down by 9/16 = 0.5625
    expect(computePreviewFitScale(1920, 1080, 640, 360, 90)).toBeCloseTo(9 / 16, 5);
    expect(computePreviewFitScale(1920, 1080, 640, 360, 270)).toBeCloseTo(9 / 16, 5);

    // 16:9 video in square 400x400 stage: drawn 400x225 -> rotated 225x400 fits at scale 1.0
    expect(computePreviewFitScale(1920, 1080, 400, 400, 90)).toBeCloseTo(1, 5);
  });

  it("builds deterministic CSS transform strings matching canvas transform order", () => {
    expect(buildCssTransform(DEFAULT_TRANSFORM)).toBe("none");
    expect(buildCssTransform({ flipH: true, flipV: false, rotation: 0 })).toBe("scale(-1, 1)");
    expect(buildCssTransform({ flipH: false, flipV: true, rotation: 180 })).toBe("scale(1, -1) rotate(180deg)");
    expect(buildCssTransform({ flipH: true, flipV: false, rotation: 90 }, 0.5625)).toBe("scale(-0.5625, 0.5625) rotate(90deg)");
    expect(buildCssTransform({ flipH: false, flipV: false, rotation: 270 }, 1)).toBe("rotate(270deg)");
  });

  it("applies matching canvas 2D transform operations in drawTransformedSource", () => {
    const calls: string[] = [];
    const mockCtx = {
      save: () => calls.push("save"),
      translate: (x: number, y: number) => calls.push(`translate(${x},${y})`),
      scale: (x: number, y: number) => calls.push(`scale(${x},${y})`),
      rotate: (rad: number) => calls.push(`rotate(${Math.round((rad * 180) / Math.PI)})`),
      drawImage: (_src: unknown, x: number, y: number, w: number, h: number) => calls.push(`drawImage(${x},${y},${w},${h})`),
      restore: () => calls.push("restore"),
    } as unknown as CanvasRenderingContext2D;

    const out = drawTransformedSource(mockCtx, {} as CanvasImageSource, 1600, 900, {
      flipH: true,
      flipV: false,
      rotation: 90,
    });

    expect(out).toEqual({ width: 900, height: 1600 });
    expect(calls).toEqual(["save", "translate(450,800)", "scale(-1,1)", "rotate(90)", "drawImage(-800,-450,1600,900)", "restore"]);
  });
});

describe("camera & photo capabilities and constraint building", () => {
  const sampleCaps: TrackCapabilitiesMap = {
    focusMode: ["continuous", "manual"],
    focusDistance: { min: 0.1, max: 10, step: 0.1 },
    exposureMode: ["continuous", "manual"],
    exposureTime: { min: 10, max: 5000, step: 10 },
    exposureCompensation: { min: -2, max: 2, step: 0.5 },
    iso: { min: 100, max: 3200, step: 100 },
    whiteBalanceMode: ["continuous", "manual"],
    colorTemperature: { min: 2800, max: 6500, step: 50 },
    zoom: { min: 1, max: 4, step: 0.1 },
    pan: { min: -180, max: 180, step: 1 },
    tilt: { min: -90, max: 90, step: 1 },
    torch: true,
    backgroundBlur: [false, true],
  };

  it("parses ranges and clamps/snaps values to step", () => {
    expect(parseRangeCapability({ min: 10, max: 100, step: 5 })).toEqual({ min: 10, max: 100, step: 5 });
    expect(parseRangeCapability({ min: 100, max: 10 })).toBeNull();
    expect(parseRangeCapability(null)).toBeNull();

    expect(clampToRange(23, { min: 10, max: 100, step: 5 })).toBe(25);
    expect(clampToRange(-5, { min: 10, max: 100, step: 5 })).toBe(10);
    expect(clampToRange(999, { min: 10, max: 100, step: 5 })).toBe(100);
    expect(getRangeStep({ min: 0, max: 1 })).toBe(0.01);
    expect(getRangeStep({ min: 0, max: 10 })).toBe(0.1);
    expect(getRangeStep({ min: 100, max: 3200, step: 50 })).toBe(50);
  });

  it("parses all 19 track controls accurately marking supported vs unsupported", () => {
    const parsed = parseTrackControls(sampleCaps, { focusMode: "continuous", iso: 400, torch: false, backgroundBlur: true });
    expect(parsed).toHaveLength(TRACK_CONTROL_DESCRIPTORS.length);
    expect(parsed).toHaveLength(19);

    const byKey = new Map(parsed.map((item) => [item.descriptor.key, item]));
    expect(byKey.get("focusMode")?.supported).toBe(true);
    expect(byKey.get("focusMode")?.currentValue).toBe("continuous");
    expect(byKey.get("iso")?.supported).toBe(true);
    expect(byKey.get("iso")?.currentValue).toBe(400);
    expect(byKey.get("torch")?.supported).toBe(true);
    expect(byKey.get("backgroundBlur")?.supported).toBe(true);
    expect(byKey.get("backgroundBlur")?.currentValue).toBe(true);

    // Unsupported on this device
    expect(byKey.get("brightness")?.supported).toBe(false);
    expect(byKey.get("eyeGazeCorrection")?.supported).toBe(false);
    expect(byKey.get("faceFraming")?.supported).toBe(false);
  });

  it("auto-switches mode to manual when adjusting focusDistance, exposureTime, or colorTemperature", () => {
    expect(buildTrackControlConstraint("focusDistance", 2.34, sampleCaps)).toEqual({
      advanced: [{ focusMode: "manual", focusDistance: 2.3 }],
    });

    expect(buildTrackControlConstraint("exposureTime", 1255, sampleCaps)).toEqual({
      advanced: [{ exposureMode: "manual", exposureTime: 1260 }],
    });

    expect(buildTrackControlConstraint("colorTemperature", 5220, sampleCaps)).toEqual({
      advanced: [{ whiteBalanceMode: "manual", colorTemperature: 5200 }],
    });

    // Does not switch focusMode if manual is unsupported
    const noManualCaps: TrackCapabilitiesMap = {
      focusMode: ["continuous"],
      focusDistance: { min: 0, max: 10, step: 1 },
    };
    expect(buildTrackControlConstraint("focusDistance", 4, noManualCaps)).toEqual({
      advanced: [{ focusDistance: 4 }],
    });
  });

  it("builds reset-to-auto constraints and video stream constraints with optional PTZ", () => {
    expect(buildResetToAutoConstraints(sampleCaps)).toEqual({
      advanced: [
        {
          focusMode: "continuous",
          exposureMode: "continuous",
          whiteBalanceMode: "continuous",
          exposureCompensation: 0,
          zoom: 1,
          pan: 0,
          tilt: 0,
          torch: false,
          backgroundBlur: false,
        },
      ],
    });

    expect(buildVideoStreamConstraints("cam-1", "4k", true)).toEqual({
      deviceId: { exact: "cam-1" },
      width: { ideal: 3840 },
      height: { ideal: 2160 },
      panTiltZoom: true,
    });

    expect(buildVideoStreamConstraints(null, "1080p", false)).toEqual({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    });
  });

  it("parses ImageCapture PhotoCapabilities and builds clamped PhotoSettings", () => {
    const photoCaps: PhotoCapabilitiesLike = {
      imageWidth: { min: 640, max: 4032, step: 16 },
      imageHeight: { min: 480, max: 3024, step: 16 },
      fillLightMode: ["auto", "off", "flash"],
      redEyeReduction: "controllable",
    };

    expect(formatMaxPhotoResolution(photoCaps)).toBe("Photo max: 4032 × 3024");
    expect(formatMaxPhotoResolution(null)).toBe("Photo API: N/A");

    const parsed = parsePhotoControls(photoCaps, { imageWidth: 2048, fillLightMode: "flash" }, { imageHeight: 1536, redEyeReduction: false });
    expect(parsed.imageWidth.supported).toBe(true);
    expect(parsed.imageWidth.currentValue).toBe(2048);
    expect(parsed.imageHeight.currentValue).toBe(1536);
    expect(parsed.fillLightMode.options).toEqual(["auto", "off", "flash"]);
    expect(parsed.redEyeReduction.supported).toBe(true);

    expect(buildEffectivePhotoSettings({ imageWidth: 9999, imageHeight: 500, fillLightMode: "flash", redEyeReduction: true }, photoCaps)).toEqual({
      imageWidth: 4032,
      imageHeight: 496,
      fillLightMode: "flash",
      redEyeReduction: true,
    });
  });
});

describe("capture formats, filenames, burst schedule, and gallery manifest", () => {
  it("maps MIME types to file extensions and builds clean filenames", () => {
    expect(getExtensionForMimeType("image/png")).toBe("png");
    expect(getExtensionForMimeType("image/jpeg")).toBe("jpg");
    expect(getExtensionForMimeType("image/webp")).toBe("webp");
    expect(getExtensionForMimeType("image/jpeg; charset=binary")).toBe("jpg");
    expect(getExtensionForMimeType("application/octet-stream")).toBe("bin");

    expect(sanitizeFilenameSegment("Logitech BRIO 4K (USB)")).toBe("logitech-brio-4k-usb");
    expect(sanitizeFilenameSegment("!!!", "cam")).toBe("cam");

    const date = new Date("2026-05-14T09:05:03.042Z");
    expect(
      buildPhotoFilename({
        cameraLabel: "FaceTime HD Camera",
        capturedAt: date,
        mimeType: "image/jpeg",
      }),
    ).toBe("photo-facetime-hd-camera-20260514-090503-042.jpg");

    expect(
      buildPhotoFilename({
        cameraLabel: "Overhead Desk Cam",
        capturedAt: date,
        mimeType: "image/png",
        burstIndex: 2,
        burstTotal: 5,
      }),
    ).toBe("photo-overhead-desk-cam-20260514-090503-042-b2of5.png");

    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(2048)).toBe("2.0 KB");
    expect(formatByteSize(2.5 * 1024 * 1024)).toBe("2.50 MB");
  });

  it("builds burst shot offset schedules", () => {
    expect(buildBurstSchedule(1, 250)).toEqual([0]);
    expect(buildBurstSchedule(3, 250)).toEqual([0, 250, 500]);
    expect(buildBurstSchedule(5, 150)).toEqual([0, 150, 300, 450, 600]);
    expect(buildBurstSchedule(0, -100)).toEqual([0]);
  });

  it("builds gallery JSON manifest excluding ephemeral blob/objectUrl fields", () => {
    const samplePhoto: CapturedPhoto = {
      id: "p-1",
      filename: "photo-desk-20260514-090503-042.webp",
      cameraId: "cam-1",
      deviceId: "dev-1",
      cameraLabel: "Desk Cam",
      blob: new Blob(["abc"], { type: "image/webp" }),
      objectUrl: "blob:http://localhost/fake",
      mimeType: "image/webp",
      byteSize: 3,
      width: 1080,
      height: 1920,
      sourceWidth: 1920,
      sourceHeight: 1080,
      requestedEngine: "auto",
      actualEngine: "takePhoto",
      reencoded: true,
      fallbackReason: null,
      transform: { flipH: true, flipV: false, rotation: 90 },
      transformAppliedToFile: true,
      capturedAtIso: "2026-05-14T09:05:03.042Z",
      burstIndex: 1,
      burstTotal: 3,
      settingsSnapshot: {
        trackSettings: { iso: 200, exposureTime: 100 },
        photoSettings: { imageWidth: 1920, imageHeight: 1080 },
      },
    };

    const exportedAt = new Date("2026-05-14T09:10:00.000Z");
    const manifest = buildGalleryManifest([samplePhoto], exportedAt);

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.exportedAtIso).toBe("2026-05-14T09:10:00.000Z");
    expect(manifest.photoCount).toBe(1);
    expect(manifest.photos[0].filename).toBe(samplePhoto.filename);
    expect(manifest.photos[0].transform).toEqual({ flipH: true, flipV: false, rotation: 90 });
    expect(manifest.photos[0].settingsSnapshot.trackSettings?.iso).toBe(200);
    expect("blob" in manifest.photos[0]).toBe(false);
    expect("objectUrl" in manifest.photos[0]).toBe(false);
  });
});

describe("environment probe and capture fallback orchestration", () => {
  it("probes all 8 browser APIs and all 19 camera constraints", () => {
    class MockImageCapture {
      track!: MediaStreamTrack;
      async takePhoto() {
        return new Blob();
      }
      async grabFrame() {
        return {} as ImageBitmap;
      }
      async getPhotoCapabilities() {
        return {};
      }
      async getPhotoSettings() {
        return {};
      }
    }

    const report = probeCameraEnvironment({
      ImageCapture: MockImageCapture,
      createImageBitmap: vi.fn(),
      OffscreenCanvas: vi.fn(),
      showDirectoryPicker: undefined,
      mediaDevices: {
        getSupportedConstraints: () => ({
          focusMode: true,
          zoom: true,
          pan: true,
          tilt: true,
          torch: false,
        }),
      },
    });

    expect(report.apiItems).toHaveLength(8);
    expect(report.constraintItems).toHaveLength(PROBED_CAMERA_CONSTRAINTS.length);
    expect(report.constraintItems).toHaveLength(19);
    expect(report.totalCount).toBe(27);
    expect(report.supportedCount).toBe(7 + 4);
    expect(report.apiItems.find((i) => i.name === "window.showDirectoryPicker")?.supported).toBe(false);
    expect(report.constraintItems.find((i) => i.name === "zoom")?.supported).toBe(true);
    expect(report.constraintItems.find((i) => i.name === "torch")?.supported).toBe(false);
  });

  it("executes capture engines with clean automatic fallback takePhoto -> grabFrame -> canvas", async () => {
    const fakeResult = (tag: string): EngineAttemptResult => ({
      blob: new Blob([tag], { type: "image/png" }),
      width: 1920,
      height: 1080,
      sourceWidth: 1920,
      sourceHeight: 1080,
      reencoded: true,
    });

    const autoTake = await runCaptureWithFallback("auto", {
      takePhoto: async () => fakeResult("tp"),
      grabFrame: async () => fakeResult("gf"),
      canvas: async () => fakeResult("cv"),
    });
    expect(autoTake.actualEngine).toBe("takePhoto");
    expect(autoTake.fallbackReason).toBeNull();

    const autoGrab = await runCaptureWithFallback("auto", {
      takePhoto: async () => {
        throw new Error("driver failed");
      },
      grabFrame: async () => fakeResult("gf"),
      canvas: async () => fakeResult("cv"),
    });
    expect(autoGrab.actualEngine).toBe("grabFrame");
    expect(autoGrab.fallbackReason).toContain("takePhoto failed: driver failed");

    const autoCanvas = await runCaptureWithFallback("auto", {
      takePhoto: undefined,
      grabFrame: async () => {
        throw new Error("no frame");
      },
      canvas: async () => fakeResult("cv"),
    });
    expect(autoCanvas.actualEngine).toBe("canvas");
    expect(autoCanvas.fallbackReason).toContain("takePhoto unavailable");
    expect(autoCanvas.fallbackReason).toContain("grabFrame failed: no frame");

    await expect(
      runCaptureWithFallback("takePhoto", {
        takePhoto: undefined,
        canvas: async () => fakeResult("cv"),
      }),
    ).rejects.toThrow("takePhoto() is not supported");
  });
});
