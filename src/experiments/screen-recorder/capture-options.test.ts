import { describe, expect, it, vi } from "vitest";
import { applyFocusBehavior, buildDisplayMediaOptions, parseResolutionCap } from "./capture-options";
import { DEFAULT_CAPTURE_CONFIG, type CaptureConfig, type CaptureControllerLike } from "./types";

describe("parseResolutionCap", () => {
  it("returns null for native and exact dimensions for presets", () => {
    expect(parseResolutionCap("native")).toBeNull();
    expect(parseResolutionCap("1920x1080")).toEqual({ width: 1920, height: 1080 });
    expect(parseResolutionCap("2560x1440")).toEqual({ width: 2560, height: 1440 });
    expect(parseResolutionCap("3840x2160")).toEqual({ width: 3840, height: 2160 });
  });
});

describe("buildDisplayMediaOptions", () => {
  it("builds clean default options with audio hints and omits auto video caps", () => {
    const opts = buildDisplayMediaOptions(DEFAULT_CAPTURE_CONFIG);

    expect(opts.video).toEqual({ cursor: "always" });
    expect(opts.audio).toEqual({
      suppressLocalAudioPlayback: false,
      restrictOwnAudio: true,
    });
    expect(opts.monitorTypeSurfaces).toBe("include");
    expect(opts.selfBrowserSurface).toBe("exclude");
    expect(opts.preferCurrentTab).toBe(false);
    expect(opts.surfaceSwitching).toBe("include");
    expect(opts.systemAudio).toBe("include");
    expect(opts.windowAudio).toBe("window");
    expect(opts.controller).toBeUndefined();
  });

  it("applies explicit displaySurface, cursor, logicalSurface, fps, and resolution caps", () => {
    const config: CaptureConfig = {
      ...DEFAULT_CAPTURE_CONFIG,
      displaySurface: "window",
      monitorTypeSurfaces: "exclude",
      selfBrowserSurface: "include",
      surfaceSwitching: "exclude",
      cursor: "motion",
      logicalSurface: "true",
      frameRate: 60,
      maxResolution: "2560x1440",
      systemAudio: "exclude",
      windowAudio: "system",
      suppressLocalAudioPlayback: true,
      restrictOwnAudio: false,
    };

    const controller: CaptureControllerLike = {
      setFocusBehavior: vi.fn(),
    };

    const opts = buildDisplayMediaOptions(config, controller);

    expect(opts.video).toEqual({
      displaySurface: "window",
      cursor: "motion",
      logicalSurface: true,
      frameRate: { ideal: 60, max: 60 },
      width: { max: 2560 },
      height: { max: 1440 },
    });
    expect(opts.audio).toEqual({
      suppressLocalAudioPlayback: true,
      restrictOwnAudio: false,
    });
    expect(opts.monitorTypeSurfaces).toBe("exclude");
    expect(opts.selfBrowserSurface).toBe("include");
    expect(opts.surfaceSwitching).toBe("exclude");
    expect(opts.systemAudio).toBe("exclude");
    expect(opts.windowAudio).toBe("system");
    expect(opts.controller).toBe(controller);
  });

  it("supports logicalSurface false and 4K / 120fps settings", () => {
    const opts = buildDisplayMediaOptions({
      ...DEFAULT_CAPTURE_CONFIG,
      displaySurface: "monitor",
      cursor: "never",
      logicalSurface: "false",
      frameRate: 120,
      maxResolution: "3840x2160",
    });

    expect(opts.video).toEqual({
      displaySurface: "monitor",
      cursor: "never",
      logicalSurface: false,
      frameRate: { ideal: 120, max: 120 },
      width: { max: 3840 },
      height: { max: 2160 },
    });
  });

  it("forces selfBrowserSurface to include when preferCurrentTab is true", () => {
    const opts = buildDisplayMediaOptions({
      ...DEFAULT_CAPTURE_CONFIG,
      preferCurrentTab: true,
      selfBrowserSurface: "exclude",
    });

    expect(opts.preferCurrentTab).toBe(true);
    expect(opts.selfBrowserSurface).toBe("include");
  });

  it("sets audio to false and omits systemAudio/windowAudio when requestAudio is false", () => {
    const opts = buildDisplayMediaOptions({
      ...DEFAULT_CAPTURE_CONFIG,
      requestAudio: false,
      systemAudio: "include",
      windowAudio: "window",
    });

    expect(opts.audio).toBe(false);
    expect(opts.systemAudio).toBeUndefined();
    expect(opts.windowAudio).toBeUndefined();
  });
});

describe("applyFocusBehavior", () => {
  it("returns default description without invoking setFocusBehavior when set to default", () => {
    const setFocusBehavior = vi.fn();
    const status = applyFocusBehavior({ setFocusBehavior }, "default");

    expect(setFocusBehavior).not.toHaveBeenCalled();
    expect(status).toContain("Default");
  });

  it("invokes setFocusBehavior for no-focus-change and focus-captured-surface", () => {
    const setFocusBehavior = vi.fn();
    const controller: CaptureControllerLike = { setFocusBehavior };

    expect(applyFocusBehavior(controller, "no-focus-change")).toBe("Applied: no-focus-change");
    expect(setFocusBehavior).toHaveBeenCalledWith("no-focus-change");

    expect(applyFocusBehavior(controller, "focus-captured-surface")).toBe("Applied: focus-captured-surface");
    expect(setFocusBehavior).toHaveBeenCalledWith("focus-captured-surface");
  });

  it("handles missing controller, missing method, and thrown browser errors gracefully", () => {
    expect(applyFocusBehavior(null, "no-focus-change")).toBe("No CaptureController");
    expect(applyFocusBehavior({}, "no-focus-change")).toBe("setFocusBehavior unsupported");

    const throwingController: CaptureControllerLike = {
      setFocusBehavior: () => {
        throw new Error("InvalidStateError: already decided");
      },
    };
    expect(applyFocusBehavior(throwingController, "no-focus-change")).toContain("InvalidStateError");
  });
});
