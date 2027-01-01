import { describe, expect, it } from "vitest";
import {
  HARDWARE_CONTROLS,
  HARDWARE_CONTROL_GROUPS,
  buildAdvancedControlConstraints,
  buildCaptureConstraints,
  buildResetHardwareConstraints,
  buildTrackFormatConstraints,
  clampNumericValue,
  formatControlNumericValue,
  parseCameraCapabilities,
} from "./camera-controls";
import type { ExtendedMediaTrackCapabilities, ExtendedMediaTrackSettings } from "./camera-types";

describe("camera-controls", () => {
  it("parses all 4 hardware control groups transparently, marking supported and unsupported items", () => {
    const capabilities: ExtendedMediaTrackCapabilities = {
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0, max: 10, step: 0.5 },
      exposureMode: ["continuous", "manual"],
      exposureTime: { min: 10, max: 1000, step: 10 },
      zoom: { min: 100, max: 400, step: 5 },
      torch: true,
      backgroundBlur: [false, true],
      // Invalid degenerate range should be treated as unsupported
      brightness: { min: 50, max: 50, step: 1 },
    };

    const settings: ExtendedMediaTrackSettings = {
      focusMode: "continuous",
      focusDistance: 2.5,
      exposureMode: "continuous",
      exposureTime: 100,
      zoom: 150,
      torch: false,
      backgroundBlur: true,
    };

    const groups = parseCameraCapabilities(capabilities, settings);
    expect(groups.map((g) => g.id)).toEqual(HARDWARE_CONTROL_GROUPS.map((g) => g.id));

    const allControls = groups.flatMap((g) => g.controls);
    expect(allControls).toHaveLength(HARDWARE_CONTROLS.length);

    const byKey = new Map(allControls.map((c) => [c.definition.key, c]));

    expect(byKey.get("focusMode")).toMatchObject({
      supported: true,
      kind: "enum",
      options: ["continuous", "manual"],
      current: "continuous",
    });

    expect(byKey.get("focusDistance")).toMatchObject({
      supported: true,
      kind: "range",
      min: 0,
      max: 10,
      step: 0.5,
      current: 2.5,
    });

    expect(byKey.get("brightness")).toMatchObject({ supported: false });
    expect(byKey.get("iso")).toMatchObject({ supported: false });
    expect(byKey.get("pan")).toMatchObject({ supported: false });
    expect(byKey.get("torch")).toMatchObject({ supported: true, current: false });
    expect(byKey.get("backgroundBlur")).toMatchObject({ supported: true, current: true });
    expect(byKey.get("eyeGazeCorrection")).toMatchObject({ supported: false, current: false });
  });

  it("clamps and snaps numeric range values accurately", () => {
    expect(clampNumericValue(150, 100, 400, 10)).toBe(150);
    expect(clampNumericValue(154, 100, 400, 10)).toBe(150);
    expect(clampNumericValue(156, 100, 400, 10)).toBe(160);
    expect(clampNumericValue(-50, 100, 400, 10)).toBe(100);
    expect(clampNumericValue(999, 100, 400, 10)).toBe(400);
    expect(clampNumericValue(Number.NaN, 10, 20, 0.5)).toBe(10);
    expect(clampNumericValue(0.37, 0, 1, 0.1)).toBeCloseTo(0.4, 5);
  });

  it("auto-switches focusMode, exposureMode, and whiteBalanceMode to manual when adjusting dependent sliders", () => {
    const capabilities: ExtendedMediaTrackCapabilities = {
      focusMode: ["continuous", "manual"],
      focusDistance: { min: 0, max: 5, step: 0.25 },
      exposureMode: ["continuous", "manual"],
      exposureTime: { min: 1, max: 500, step: 1 },
      whiteBalanceMode: ["continuous", "manual"],
      colorTemperature: { min: 2800, max: 6500, step: 100 },
      zoom: { min: 1, max: 4, step: 0.5 },
    };

    const autoSettings: ExtendedMediaTrackSettings = {
      focusMode: "continuous",
      exposureMode: "continuous",
      whiteBalanceMode: "continuous",
    };

    expect(buildAdvancedControlConstraints("focusDistance", 99, capabilities, autoSettings)).toEqual({
      advanced: [{ focusMode: "manual", focusDistance: 5 }],
    });

    expect(buildAdvancedControlConstraints("exposureTime", 120, capabilities, autoSettings)).toEqual({
      advanced: [{ exposureMode: "manual", exposureTime: 120 }],
    });

    expect(buildAdvancedControlConstraints("colorTemperature", 5240, capabilities, autoSettings)).toEqual({
      advanced: [{ whiteBalanceMode: "manual", colorTemperature: 5200 }],
    });

    // Already manual: does not redundantly re-add focusMode
    expect(buildAdvancedControlConstraints("focusDistance", 2.1, capabilities, { focusMode: "manual" })).toEqual({
      advanced: [{ focusDistance: 2 }],
    });

    // Non-mode-coupled control (zoom) does not touch mode keys
    expect(buildAdvancedControlConstraints("zoom", 2.4, capabilities, autoSettings)).toEqual({
      advanced: [{ zoom: 2.5 }],
    });
  });

  it("builds reset constraints only for supported capabilities", () => {
    const capabilities: ExtendedMediaTrackCapabilities = {
      focusMode: ["continuous", "manual"],
      exposureMode: ["manual"], // continuous unsupported -> should not set
      whiteBalanceMode: ["continuous", "manual"],
      exposureCompensation: { min: -2, max: 2, step: 0.5 },
      zoom: { min: 100, max: 500, step: 10 },
      pan: { min: -36000, max: 36000, step: 3600 },
      tilt: { min: 10, max: 50, step: 5 }, // 0 outside range -> should not set
      torch: true,
      backgroundBlur: [false, true],
      faceFraming: false,
    };

    expect(buildResetHardwareConstraints(capabilities)).toEqual({
      advanced: [
        {
          focusMode: "continuous",
          whiteBalanceMode: "continuous",
          exposureCompensation: 0,
          zoom: 100,
          pan: 0,
          torch: false,
          backgroundBlur: false,
        },
      ],
    });
  });

  it("builds getUserMedia constraints with optional PTZ, resolution, FPS, and audio", () => {
    expect(
      buildCaptureConstraints({
        deviceId: "cam-abc",
        resolutionPreset: "2160p",
        fpsPreset: 60,
        requestPtz: true,
        includeAudio: false,
      }),
    ).toEqual({
      video: {
        deviceId: { exact: "cam-abc" },
        width: { ideal: 3840 },
        height: { ideal: 2160 },
        frameRate: { ideal: 60 },
        pan: true,
        tilt: true,
        zoom: true,
      },
      audio: false,
    });

    expect(
      buildCaptureConstraints({
        resolutionPreset: "auto",
        fpsPreset: "auto",
        requestPtz: false,
        includeAudio: true,
      }),
    ).toEqual({
      video: {},
      audio: true,
    });

    expect(buildTrackFormatConstraints("720p", 30)).toEqual({
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    });
  });

  it("formats numeric readouts cleanly based on step precision", () => {
    expect(formatControlNumericValue(5200, 100, "K")).toBe("5200 K");
    expect(formatControlNumericValue(1.5, 0.25, "EV")).toBe("1.50 EV");
    expect(formatControlNumericValue(undefined, 1)).toBe("—");
  });
});
