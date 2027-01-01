import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SCREEN_CAPTURE_OPTIONS, applyControllerFocusBehavior, buildScreenDisplayMediaOptions } from "./screen-options";
import type { CaptureControllerLike } from "./types";

describe("screen capture options", () => {
  it("builds DisplayMediaStreamOptions with modern audio, surface, and CaptureController options", () => {
    const controller: CaptureControllerLike = { setFocusBehavior: vi.fn() };
    const defaultOpts = buildScreenDisplayMediaOptions(DEFAULT_SCREEN_CAPTURE_OPTIONS, controller);
    expect((defaultOpts.video as Record<string, unknown>).displaySurface).toBeUndefined();
    expect(defaultOpts.monitorTypeSurfaces).toBe("include");
    expect(defaultOpts.selfBrowserSurface).toBe("include");
    expect(defaultOpts.systemAudio).toBe("include");
    expect(defaultOpts.audio).toBeTruthy();

    const opts = buildScreenDisplayMediaOptions(
      {
        ...DEFAULT_SCREEN_CAPTURE_OPTIONS,
        displaySurface: "window",
        frameRate: 60,
        requestAudio: true,
      },
      controller,
    );

    expect(opts.video).toEqual({ cursor: "always", displaySurface: "window", frameRate: { ideal: 60 } });
    expect(opts.systemAudio).toBe("include");
    expect(opts.windowAudio).toBe("window");
    expect(opts.controller).toBe(controller);

    const noAudio = buildScreenDisplayMediaOptions({ ...DEFAULT_SCREEN_CAPTURE_OPTIONS, requestAudio: false });
    expect(noAudio.audio).toBe(false);
    expect(noAudio.systemAudio).toBe("exclude");
    expect(noAudio.windowAudio).toBe("exclude");
  });

  it("applies focus behavior safely on CaptureController", () => {
    const setFocusBehavior = vi.fn();
    applyControllerFocusBehavior({ setFocusBehavior }, "no-focus-change");
    expect(setFocusBehavior).toHaveBeenCalledWith("no-focus-change");

    applyControllerFocusBehavior({ setFocusBehavior }, "default");
    expect(setFocusBehavior).toHaveBeenCalledTimes(1);

    // Swallows errors if browser rejects focus behavior
    expect(() =>
      applyControllerFocusBehavior(
        {
          setFocusBehavior: () => {
            throw new Error("too late");
          },
        },
        "focus-captured-surface",
      ),
    ).not.toThrow();
  });
});
