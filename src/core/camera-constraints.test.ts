import { describe, expect, it } from "vitest";
import {
  CAMERA_CONTROL_DESCRIPTORS,
  buildCameraControlConstraint,
  buildCameraDimensionConstraints,
  buildCameraStreamConstraints,
  buildResetCameraConstraints,
  clampRangeValue,
  doesTrackMatchDimensions,
  extractCameraControlValues,
  formatCameraModeLabel,
  getSupportedCameraDimensions,
  getSupportedCameraFps,
  parseCameraCapabilities,
  parsePhotoCapabilities,
  resolveAutoPhotoEngineOrder,
  sanitizePhotoSettings,
} from "./camera-constraints";

describe("camera constraints & capabilities", () => {
  it("parses all 19 hardware controls cleanly from raw track capabilities", () => {
    const parsed = parseCameraCapabilities({
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0.1, max: 5, step: 0.05 },
      exposureMode: ["continuous", "manual"],
      exposureCompensation: { min: -2, max: 2, step: 0.25 },
      torch: true,
      backgroundBlur: [false, true],
    });

    expect(parsed).toHaveLength(CAMERA_CONTROL_DESCRIPTORS.length);
    const byKey = new Map(parsed.map((p) => [p.descriptor.key, p]));
    expect(byKey.get("focusMode")?.supported).toBe(true);
    expect(byKey.get("focusMode")?.options).toEqual(["continuous", "manual"]);
    expect(byKey.get("focusDistance")?.range).toEqual({ min: 0.1, max: 5, step: 0.05 });
    expect(byKey.get("torch")?.supported).toBe(true);
    expect(byKey.get("backgroundBlur")?.supported).toBe(true);
    expect(byKey.get("pan")?.supported).toBe(false);
  });

  it("filters supported camera dimensions and FPS against hardware capability ranges", () => {
    const brio4kCaps = {
      width: { min: 320, max: 4096 },
      height: { min: 240, max: 2160 },
      frameRate: { min: 15, max: 60 },
    };
    const dims = getSupportedCameraDimensions(brio4kCaps);
    expect(dims[0]).toEqual({ id: "4096x2160", label: "4096×2160 (Max)", width: 4096, height: 2160 });
    expect(dims.some((d) => d.width === 3840 && d.height === 2160)).toBe(true);
    expect(dims.some((d) => d.width === 1920 && d.height === 1080)).toBe(true);
    expect(getSupportedCameraFps(brio4kCaps)).toEqual([60, 30, 24, 15]);

    const hdOnlyCaps = {
      width: { min: 320, max: 1280 },
      height: { min: 240, max: 720 },
      frameRate: { min: 15, max: 30 },
    };
    const hdDims = getSupportedCameraDimensions(hdOnlyCaps);
    expect(hdDims.every((d) => d.width <= 1280 && d.height <= 720)).toBe(true);
    expect(getSupportedCameraFps(hdOnlyCaps)).toEqual([30, 24, 15]);

    expect(buildCameraDimensionConstraints({ width: 1920, height: 1080, frameRate: 60, exact: true })).toEqual({
      width: { exact: 1920 },
      height: { exact: 1080 },
      frameRate: { ideal: 60 },
    });
    expect(doesTrackMatchDimensions({ width: 1920, height: 1080 }, 1920, 1080)).toBe(true);
    expect(doesTrackMatchDimensions({ width: 640, height: 480 }, 1920, 1080)).toBe(false);
  });

  it("clamps and snaps range values and auto-switches focus/exposure/WB to manual mode", () => {
    expect(clampRangeValue(10, { min: 0, max: 5, step: 0.5 })).toBe(5);
    expect(clampRangeValue(1.37, { min: 0, max: 5, step: 0.25 })).toBe(1.25);

    const caps = {
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0.1, max: 4.0, step: 0.1 },
      whiteBalanceMode: ["continuous", "manual"],
      colorTemperature: { min: 2800, max: 6500, step: 50 },
    };

    expect(buildCameraControlConstraint("focusDistance", 2.34, caps)).toEqual({
      focusMode: "manual",
      focusDistance: 2.3,
    });

    expect(buildCameraControlConstraint("colorTemperature", 9000, caps)).toEqual({
      whiteBalanceMode: "manual",
      colorTemperature: 6500,
    });
  });

  it("builds reset-to-auto, PTZ stream constraints, and photo capabilities", () => {
    const reset = buildResetCameraConstraints({
      focusMode: ["continuous", "manual"],
      exposureMode: ["auto", "manual"],
      exposureCompensation: { min: -2, max: 2, step: 0.5 },
      torch: true,
    });
    expect(reset).toEqual({
      focusMode: "continuous",
      exposureMode: "auto",
      exposureCompensation: 0,
      torch: false,
    });

    const streamConstraints = buildCameraStreamConstraints({
      deviceId: "cam-1",
      width: 1920,
      height: 1080,
      frameRate: 60,
      requestPtz: true,
    });
    expect(streamConstraints).toEqual({
      video: {
        deviceId: { exact: "cam-1" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 60 },
        pan: true,
        tilt: true,
        zoom: true,
      },
      audio: false,
    });

    const photoCaps = parsePhotoCapabilities({
      imageWidth: { min: 640, max: 4032, step: 16 },
      imageHeight: { min: 480, max: 3024, step: 16 },
      fillLightMode: ["auto", "off", "flash"],
      redEyeReduction: "controllable",
    });
    expect(photoCaps?.redEyeReduction).toBe("controllable");
    expect(sanitizePhotoSettings({ imageWidth: 9999, fillLightMode: "flash", redEyeReduction: true }, photoCaps)).toEqual({
      imageWidth: 4032,
      fillLightMode: "flash",
      redEyeReduction: true,
    });

    expect(extractCameraControlValues({ iso: 800, focusMode: "manual", torch: false, ignored: "x" })).toEqual({
      iso: 800,
      focusMode: "manual",
      torch: false,
    });

    expect(formatCameraModeLabel("continuous", ["continuous", "manual"])).toBe("Auto");
    expect(formatCameraModeLabel("continuous", ["auto", "continuous", "manual"])).toBe("Auto (Continuous)");
    expect(formatCameraModeLabel("manual")).toBe("Manual");
    expect(formatCameraModeLabel("single-shot")).toBe("Single-shot");

    expect(resolveAutoPhotoEngineOrder({})).toEqual(["grabFrame", "canvas", "takePhoto"]);
    expect(resolveAutoPhotoEngineOrder({ fillLightMode: "flash" })).toEqual(["takePhoto", "grabFrame", "canvas"]);
    expect(resolveAutoPhotoEngineOrder({ redEyeReduction: true })).toEqual(["takePhoto", "grabFrame", "canvas"]);
  });
});
