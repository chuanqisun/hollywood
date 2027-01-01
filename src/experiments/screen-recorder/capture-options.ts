import type {
  CaptureConfig,
  CaptureControllerConstructorLike,
  CaptureControllerLike,
  ExtendedDisplayAudioConstraints,
  ExtendedDisplayMediaStreamOptions,
  ExtendedDisplayVideoConstraints,
  FocusBehaviorOption,
  MaxResolutionOption,
} from "./types";

const RESOLUTION_CAPS: Readonly<Record<Exclude<MaxResolutionOption, "native">, { readonly width: number; readonly height: number }>> = {
  "1920x1080": { width: 1920, height: 1080 },
  "2560x1440": { width: 2560, height: 1440 },
  "3840x2160": { width: 3840, height: 2160 },
};

export function parseResolutionCap(cap: MaxResolutionOption): { readonly width: number; readonly height: number } | null {
  if (cap === "native") return null;
  return RESOLUTION_CAPS[cap];
}

export function buildDisplayMediaOptions(config: CaptureConfig, controller?: CaptureControllerLike | null): ExtendedDisplayMediaStreamOptions {
  const video: ExtendedDisplayVideoConstraints = {
    cursor: config.cursor,
  };

  if (config.displaySurface !== "auto") {
    video.displaySurface = config.displaySurface;
  }

  if (config.logicalSurface === "true") {
    video.logicalSurface = true;
  } else if (config.logicalSurface === "false") {
    video.logicalSurface = false;
  }

  if (config.frameRate !== "auto") {
    video.frameRate = { ideal: config.frameRate, max: config.frameRate };
  }

  const resCap = parseResolutionCap(config.maxResolution);
  if (resCap) {
    video.width = { max: resCap.width };
    video.height = { max: resCap.height };
  }

  const audio: boolean | ExtendedDisplayAudioConstraints = config.requestAudio
    ? {
        suppressLocalAudioPlayback: config.suppressLocalAudioPlayback,
        restrictOwnAudio: config.restrictOwnAudio,
      }
    : false;

  // Chromium throws TypeError if preferCurrentTab: true is combined with selfBrowserSurface: "exclude".
  const effectiveSelfBrowserSurface = config.preferCurrentTab ? "include" : config.selfBrowserSurface;

  const options: ExtendedDisplayMediaStreamOptions = {
    video,
    audio,
    monitorTypeSurfaces: config.monitorTypeSurfaces,
    selfBrowserSurface: effectiveSelfBrowserSurface,
    preferCurrentTab: config.preferCurrentTab,
    surfaceSwitching: config.surfaceSwitching,
  };

  if (config.requestAudio) {
    options.systemAudio = config.systemAudio;
    options.windowAudio = config.windowAudio;
  }

  if (controller) {
    options.controller = controller;
  }

  return options;
}

export function createCaptureControllerIfSupported(): CaptureControllerLike | null {
  const ctor = (globalThis as unknown as { CaptureController?: CaptureControllerConstructorLike }).CaptureController;
  if (typeof ctor !== "function") return null;
  try {
    return new ctor();
  } catch {
    return null;
  }
}

export function applyFocusBehavior(controller: CaptureControllerLike | null, behavior: FocusBehaviorOption): string {
  if (behavior === "default") {
    return "Default (browser decides)";
  }
  if (!controller) {
    return "No CaptureController";
  }
  if (typeof controller.setFocusBehavior !== "function") {
    return "setFocusBehavior unsupported";
  }
  try {
    controller.setFocusBehavior(behavior);
    return `Applied: ${behavior}`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Ignored (${message})`;
  }
}
