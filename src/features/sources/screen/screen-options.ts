import type { CaptureControllerLike } from "../../../shared/media-types";
import type { DisplayAudioPrefs } from "../../preferences/preferences";

export interface ScreenCaptureOptionsInput extends DisplayAudioPrefs {
  readonly displaySurface: "auto" | "monitor" | "window" | "browser";
  readonly monitorTypeSurfaces: "include" | "exclude";
  readonly selfBrowserSurface: "exclude" | "include";
  readonly surfaceSwitching: "include" | "exclude";
  readonly cursor: "always" | "motion" | "never";
  readonly requestAudio: boolean;
  readonly systemAudio: "include" | "exclude";
  readonly windowAudio: "window" | "system" | "exclude";
  readonly focusBehavior: "default" | "no-focus-change" | "focus-captured-surface";
  readonly frameRate: number | "auto";
}

export const DEFAULT_SCREEN_CAPTURE_OPTIONS: ScreenCaptureOptionsInput = {
  displaySurface: "auto",
  monitorTypeSurfaces: "include",
  selfBrowserSurface: "include",
  surfaceSwitching: "include",
  cursor: "always",
  requestAudio: true,
  systemAudio: "include",
  windowAudio: "window",
  suppressLocalAudioPlayback: false,
  restrictOwnAudio: true,
  focusBehavior: "no-focus-change",
  frameRate: 60,
};

export function buildScreenDisplayMediaOptions(options: ScreenCaptureOptionsInput, controller?: CaptureControllerLike | null): Record<string, unknown> {
  const video: Record<string, unknown> = { cursor: options.cursor };
  if (options.displaySurface !== "auto") video.displaySurface = options.displaySurface;
  if (options.frameRate !== "auto") video.frameRate = { ideal: options.frameRate };

  const audio: boolean | Record<string, unknown> = options.requestAudio
    ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        suppressLocalAudioPlayback: options.suppressLocalAudioPlayback,
        restrictOwnAudio: options.restrictOwnAudio,
      }
    : false;

  const result: Record<string, unknown> = {
    video,
    audio,
    monitorTypeSurfaces: options.monitorTypeSurfaces,
    selfBrowserSurface: options.selfBrowserSurface,
    surfaceSwitching: options.surfaceSwitching,
    systemAudio: options.requestAudio ? options.systemAudio : "exclude",
    windowAudio: options.requestAudio ? options.windowAudio : "exclude",
  };
  if (controller) result.controller = controller;
  return result;
}

export function applyControllerFocusBehavior(controller: CaptureControllerLike | null | undefined, behavior: ScreenCaptureOptionsInput["focusBehavior"]): void {
  if (!controller || behavior === "default" || typeof controller.setFocusBehavior !== "function") return;
  try {
    controller.setFocusBehavior(behavior);
  } catch {
    // Browser may reject if focus decision window elapsed or surface type disallows it
  }
}
