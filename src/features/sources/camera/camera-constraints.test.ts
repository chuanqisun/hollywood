import { describe, expect, it } from "vitest";
import {
  buildCameraControlConstraint,
  buildCameraDimensionConstraints,
  buildCameraStreamConstraints,
  buildResetCameraConstraints,
  buildSavedControlsConstraintBatch,
  clampRangeValue,
  doesTrackMatchDimensions,
  extractCameraControlValues,
  getSupportedCameraDimensions,
  getSupportedCameraFps,
  parseCameraCapabilities,
  parsePhotoCapabilities,
  resolveAutoPhotoEngineOrder,
  sanitizePhotoSettings,
} from "./camera-constraints";

describe("camera constraints & capabilities", () => {
  it("identifies supported vs unsupported hardware controls and filters resolution/FPS to sensor bounds", () => {
    const rawCaps = {
      width: { min: 320, max: 4096 },
      height: { min: 240, max: 2160 },
      frameRate: { min: 15, max: 60 },
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0.1, max: 5, step: 0.05 },
      torch: true,
    };

    const byKey = new Map(parseCameraCapabilities(rawCaps).map((p) => [p.descriptor.key, p]));
    expect(byKey.get("focusMode")?.supported).toBe(true);
    expect(byKey.get("focusDistance")?.range).toEqual({ min: 0.1, max: 5, step: 0.05 });
    expect(byKey.get("torch")?.supported).toBe(true);
    expect(byKey.get("pan")?.supported).toBe(false);

    const dims = getSupportedCameraDimensions(rawCaps);
    expect(dims[0].width).toBe(4096);
    expect(dims[0].height).toBe(2160);
    expect(dims.every((d) => d.width <= 4096 && d.height <= 2160)).toBe(true);
    expect(getSupportedCameraFps(rawCaps).every((f) => f >= 15 && f <= 60)).toBe(true);

    const hdDims = getSupportedCameraDimensions({ width: { min: 320, max: 1280 }, height: { min: 240, max: 720 } });
    expect(hdDims.every((d) => d.width <= 1280 && d.height <= 720)).toBe(true);

    expect(doesTrackMatchDimensions({ width: 1920, height: 1080 }, 1920, 1080)).toBe(true);
    expect(doesTrackMatchDimensions({ width: 640, height: 480 }, 1920, 1080)).toBe(false);
  });

  it("clamps range values to hardware steps and switches dependent mode to manual automatically", () => {
    expect(clampRangeValue(10, { min: 0, max: 5, step: 0.5 })).toBe(5);
    expect(clampRangeValue(1.37, { min: 0, max: 5, step: 0.25 })).toBe(1.25);

    const caps = {
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0.1, max: 4.0, step: 0.1 },
      whiteBalanceMode: ["continuous", "manual"],
      colorTemperature: { min: 2800, max: 6500, step: 50 },
    };

    expect(buildCameraControlConstraint("focusDistance", 2.34, caps)).toEqual({ focusMode: "manual", focusDistance: 2.3 });
    expect(buildCameraControlConstraint("colorTemperature", 9000, caps)).toEqual({ whiteBalanceMode: "manual", colorTemperature: 6500 });
  });

  it("restores saved hardware controls safely by filtering unsupported keys, clamping ranges, and excluding torch", () => {
    const caps = {
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0.1, max: 2.0, step: 0.1 },
      brightness: { min: 0, max: 100, step: 1 },
      torch: true,
    };

    const batch = buildSavedControlsConstraintBatch(
      {
        focusDistance: 5.0, // exceeds max -> clamped to 2.0 + switches focusMode to manual
        brightness: 60,
        colorTemperature: 5000, // unsupported -> skipped
        torch: true, // excluded for safety
      },
      caps,
    );

    expect(batch).toEqual({ focusMode: "manual", focusDistance: 2.0, brightness: 60 });
  });

  it("builds reset-to-auto, PTZ constraints, and selects still photo engine order based on hardware settings", () => {
    const reset = buildResetCameraConstraints({
      focusMode: ["continuous", "manual"],
      exposureMode: ["auto", "manual"],
      exposureCompensation: { min: -2, max: 2, step: 0.5 },
      torch: true,
    });
    expect(reset).toEqual({ focusMode: "continuous", exposureMode: "auto", exposureCompensation: 0, torch: false });

    const streamConstraints = buildCameraStreamConstraints({ deviceId: "cam-1", width: 1920, height: 1080, frameRate: 60, requestPtz: true });
    expect(buildCameraDimensionConstraints({ width: 1920, height: 1080, exact: true })).toEqual({ width: { exact: 1920 }, height: { exact: 1080 } });
    expect(streamConstraints.audio).toBe(false);
    expect((streamConstraints.video as Record<string, unknown>).pan).toBe(true);

    const photoCaps = parsePhotoCapabilities({
      imageWidth: { min: 640, max: 4032, step: 16 },
      fillLightMode: ["auto", "flash"],
      redEyeReduction: "controllable",
    });
    expect(sanitizePhotoSettings({ imageWidth: 9999, fillLightMode: "flash", redEyeReduction: true }, photoCaps)).toEqual({
      imageWidth: 4032,
      fillLightMode: "flash",
      redEyeReduction: true,
    });

    expect(extractCameraControlValues({ iso: 800, focusMode: "manual", torch: false, unknownKey: 123 })).toEqual({
      iso: 800,
      focusMode: "manual",
      torch: false,
    });

    // Without still-only hardware settings, instant frame grab runs before slower hardware takePhoto
    expect(resolveAutoPhotoEngineOrder({})[0]).toBe("grabFrame");
    expect(resolveAutoPhotoEngineOrder({ fillLightMode: "flash" })[0]).toBe("takePhoto");
  });
});
