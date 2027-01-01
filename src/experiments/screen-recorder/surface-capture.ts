import { BehaviorSubject } from "rxjs";
import { applyFocusBehavior, buildDisplayMediaOptions, createCaptureControllerIfSupported } from "./capture-options";
import { IDENTITY_TRANSFORM } from "./transform";
import type {
  BrowserCaptureMediaStreamTrackLike,
  CaptureConfig,
  CaptureControllerLike,
  ContentHintOption,
  CropTargetLike,
  RestrictionTargetLike,
  SurfaceEntry,
  SurfaceState,
} from "./types";

interface CropTargetApi {
  readonly fromElement?: (element: Element) => Promise<CropTargetLike>;
}

interface RestrictionTargetApi {
  readonly fromElement?: (element: Element) => Promise<RestrictionTargetLike>;
}

export async function captureDisplaySurface(config: CaptureConfig, sequenceNumber: number): Promise<SurfaceEntry> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
    throw new Error("navigator.mediaDevices.getDisplayMedia is not supported in this browser.");
  }

  const controller = createCaptureControllerIfSupported();
  const options = buildDisplayMediaOptions(config, controller);

  const stream = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);

  // Per Conditional Focus spec, call setFocusBehavior immediately after getDisplayMedia resolves.
  const focusBehaviorApplied = applyFocusBehavior(controller, config.focusBehavior);

  const videoTrack = stream.getVideoTracks()[0] as BrowserCaptureMediaStreamTrackLike | undefined;
  if (!videoTrack) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error("Captured stream does not contain a video track.");
  }

  const audioTrack = stream.getAudioTracks()[0] ?? null;

  if (config.contentHint && "contentHint" in videoTrack) {
    try {
      videoTrack.contentHint = config.contentHint;
    } catch {
      // Ignore if browser rejects contentHint assignment.
    }
  }

  const settings = readTrackSettings(videoTrack);
  const capabilities = readTrackCapabilities(videoTrack);
  const audioSettings = audioTrack ? readTrackSettings(audioTrack) : null;
  const displaySurface = readStringSetting(settings, "displaySurface", "unknown");
  const zoomInfo = readControllerZoomState(controller);
  const id = createSurfaceId(sequenceNumber);
  const defaultLabel = buildDefaultSurfaceLabel(displaySurface, videoTrack.label, sequenceNumber);

  const initialState: SurfaceState = {
    id,
    label: defaultLabel,
    armed: true,
    status: videoTrack.readyState === "ended" ? "ended" : "live",
    displaySurface,
    width: readNumberSetting(settings, "width", 0),
    height: readNumberSetting(settings, "height", 0),
    frameRate: readNullableNumberSetting(settings, "frameRate"),
    cursor: readStringSetting(settings, "cursor", config.cursor),
    hasAudio: Boolean(audioTrack),
    audioLabel: audioTrack?.label || (audioTrack ? "Captured Audio" : ""),
    contentHint: readContentHint(videoTrack, config.contentHint),
    audioMode: audioTrack ? "muxed" : "video-only",
    transform: { ...IDENTITY_TRANSFORM },
    transformMode: "raw",
    zoomLevel: zoomInfo.zoomLevel,
    supportedZoomLevels: zoomInfo.supportedZoomLevels,
    zoomSupported: zoomInfo.zoomSupported,
    wheelForwardSupported: Boolean(controller && typeof controller.forwardWheel === "function"),
    wheelForwardActive: false,
    focusBehaviorApplied,
    regionMode: "none",
    regionStatus: "",
    recordedVideoBytes: 0,
    recordedAudioBytes: 0,
    droppedFrames: 0,
    totalFrames: 0,
    settingsSnapshot: settings,
    capabilitiesSnapshot: capabilities,
    audioSettingsSnapshot: audioSettings,
    lastError: null,
  };

  return {
    id,
    stream,
    videoTrack,
    audioTrack,
    controller,
    state$: new BehaviorSubject<SurfaceState>(initialState),
    capturedAtIso: new Date().toISOString(),
    captureOptionsSummary: summarizeCaptureOptions(config),
  };
}

export function patchSurfaceState(entry: SurfaceEntry, patch: Partial<SurfaceState>): void {
  const current = entry.state$.value;
  entry.state$.next({ ...current, ...patch });
}

export function refreshSurfaceTelemetry(entry: SurfaceEntry, videoEl: HTMLVideoElement | null): void {
  const current = entry.state$.value;
  const settings = readTrackSettings(entry.videoTrack);
  const capabilities = readTrackCapabilities(entry.videoTrack);
  const audioSettings = entry.audioTrack ? readTrackSettings(entry.audioTrack) : null;
  const displaySurface = readStringSetting(settings, "displaySurface", current.displaySurface);
  const width = videoEl && videoEl.videoWidth > 0 ? videoEl.videoWidth : readNumberSetting(settings, "width", current.width);
  const height = videoEl && videoEl.videoHeight > 0 ? videoEl.videoHeight : readNumberSetting(settings, "height", current.height);
  const frameRate = readNullableNumberSetting(settings, "frameRate") ?? current.frameRate;
  const cursor = readStringSetting(settings, "cursor", current.cursor);
  const zoomInfo = readControllerZoomState(entry.controller);

  let droppedFrames = current.droppedFrames;
  let totalFrames = current.totalFrames;
  if (videoEl && typeof videoEl.getVideoPlaybackQuality === "function") {
    const quality = videoEl.getVideoPlaybackQuality();
    droppedFrames = quality.droppedVideoFrames;
    totalFrames = quality.totalVideoFrames;
  }

  const nextStatus = entry.videoTrack.readyState === "ended" ? "ended" : current.status;

  patchSurfaceState(entry, {
    status: nextStatus,
    displaySurface,
    width,
    height,
    frameRate,
    cursor,
    zoomLevel: zoomInfo.zoomLevel,
    supportedZoomLevels: zoomInfo.supportedZoomLevels,
    zoomSupported: zoomInfo.zoomSupported,
    droppedFrames,
    totalFrames,
    settingsSnapshot: settings,
    capabilitiesSnapshot: capabilities,
    audioSettingsSnapshot: audioSettings,
  });
}

export function applyContentHintLive(entry: SurfaceEntry, hint: ContentHintOption): void {
  if ("contentHint" in entry.videoTrack) {
    try {
      entry.videoTrack.contentHint = hint;
      patchSurfaceState(entry, { contentHint: hint, lastError: null });
    } catch (err) {
      patchSurfaceState(entry, { lastError: `contentHint failed: ${formatError(err)}` });
    }
  } else {
    patchSurfaceState(entry, { contentHint: hint });
  }
}

export async function runControllerZoomAction(entry: SurfaceEntry, action: "increase" | "decrease" | "reset"): Promise<void> {
  const controller = entry.controller;
  if (!controller) {
    patchSurfaceState(entry, { lastError: "CaptureController unavailable." });
    return;
  }

  try {
    if (action === "increase" && typeof controller.increaseZoomLevel === "function") {
      await controller.increaseZoomLevel();
    } else if (action === "decrease" && typeof controller.decreaseZoomLevel === "function") {
      await controller.decreaseZoomLevel();
    } else if (action === "reset" && typeof controller.resetZoomLevel === "function") {
      await controller.resetZoomLevel();
    } else {
      patchSurfaceState(entry, { lastError: `Controller method for ${action} zoom is unsupported.` });
      return;
    }

    const zoomInfo = readControllerZoomState(controller);
    patchSurfaceState(entry, {
      zoomLevel: zoomInfo.zoomLevel,
      supportedZoomLevels: zoomInfo.supportedZoomLevels,
      zoomSupported: zoomInfo.zoomSupported,
      lastError: null,
    });
  } catch (err) {
    patchSurfaceState(entry, { lastError: `Zoom ${action} rejected: ${formatError(err)}` });
  }
}

export async function toggleControllerWheelForward(entry: SurfaceEntry, videoEl: HTMLVideoElement | null): Promise<void> {
  const controller = entry.controller;
  if (!controller || typeof controller.forwardWheel !== "function") {
    patchSurfaceState(entry, { lastError: "CaptureController.forwardWheel is unsupported." });
    return;
  }

  const nextActive = !entry.state$.value.wheelForwardActive;
  try {
    await controller.forwardWheel(nextActive ? videoEl : null);
    patchSurfaceState(entry, { wheelForwardActive: nextActive, lastError: null });
  } catch (err) {
    patchSurfaceState(entry, { wheelForwardActive: false, lastError: `forwardWheel rejected: ${formatError(err)}` });
  }
}

export async function applyRegionOrElementCapture(entry: SurfaceEntry, mode: "crop" | "restrict" | "clear", targetElement: HTMLElement | null): Promise<void> {
  const track = entry.videoTrack;
  const g = globalThis as unknown as {
    CropTarget?: CropTargetApi;
    RestrictionTarget?: RestrictionTargetApi;
  };

  try {
    if (mode === "clear") {
      if (entry.state$.value.regionMode === "cropped" && typeof track.cropTo === "function") {
        await track.cropTo(null);
      }
      if (entry.state$.value.regionMode === "restricted" && typeof track.restrictTo === "function") {
        await track.restrictTo(null);
      }
      patchSurfaceState(entry, { regionMode: "none", regionStatus: "Cleared", lastError: null });
      return;
    }

    if (!targetElement) {
      patchSurfaceState(entry, { lastError: "Region / Element Capture Lab target element is not mounted." });
      return;
    }

    if (mode === "crop") {
      if (typeof g.CropTarget?.fromElement !== "function" || typeof track.cropTo !== "function") {
        patchSurfaceState(entry, { lastError: "Region Capture (CropTarget.fromElement / track.cropTo) is unsupported." });
        return;
      }
      if (entry.state$.value.regionMode === "restricted" && typeof track.restrictTo === "function") {
        await track.restrictTo(null);
      }
      const cropTarget = await g.CropTarget.fromElement(targetElement);
      await track.cropTo(cropTarget);
      patchSurfaceState(entry, { regionMode: "cropped", regionStatus: "Cropped to Lab box", lastError: null });
      return;
    }

    if (typeof g.RestrictionTarget?.fromElement !== "function" || typeof track.restrictTo !== "function") {
      patchSurfaceState(entry, { lastError: "Element Capture (RestrictionTarget.fromElement / track.restrictTo) is unsupported." });
      return;
    }
    if (entry.state$.value.regionMode === "cropped" && typeof track.cropTo === "function") {
      await track.cropTo(null);
    }
    const restrictionTarget = await g.RestrictionTarget.fromElement(targetElement);
    await track.restrictTo(restrictionTarget);
    patchSurfaceState(entry, { regionMode: "restricted", regionStatus: "Restricted to Lab box", lastError: null });
  } catch (err) {
    patchSurfaceState(entry, {
      regionStatus: "Requires self-tab capture",
      lastError: `${mode} failed: ${formatError(err)}`,
    });
  }
}

export function stopSurfaceTracks(entry: SurfaceEntry): void {
  if (entry.controller && entry.state$.value.wheelForwardActive && typeof entry.controller.forwardWheel === "function") {
    void entry.controller.forwardWheel(null).catch(() => {});
  }
  for (const track of entry.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors.
    }
  }
}

export function readControllerZoomState(controller: CaptureControllerLike | null): {
  readonly zoomLevel: number | null;
  readonly supportedZoomLevels: readonly number[];
  readonly zoomSupported: boolean;
} {
  if (!controller) {
    return { zoomLevel: null, supportedZoomLevels: [], zoomSupported: false };
  }

  let supportedZoomLevels: number[] = [];
  if (typeof controller.getSupportedZoomLevels === "function") {
    try {
      const levels = controller.getSupportedZoomLevels();
      if (Array.isArray(levels)) {
        supportedZoomLevels = levels;
      }
    } catch {
      supportedZoomLevels = [];
    }
  }

  let zoomLevel: number | null = null;
  try {
    if (typeof controller.zoomLevel === "number" && Number.isFinite(controller.zoomLevel)) {
      zoomLevel = controller.zoomLevel;
    }
  } catch {
    zoomLevel = null;
  }

  const hasMethods =
    typeof controller.increaseZoomLevel === "function" && typeof controller.decreaseZoomLevel === "function" && typeof controller.resetZoomLevel === "function";

  const zoomSupported = hasMethods && (supportedZoomLevels.length > 0 || zoomLevel !== null);
  return { zoomLevel, supportedZoomLevels, zoomSupported };
}

function readTrackSettings(track: MediaStreamTrack): Record<string, unknown> {
  try {
    return { ...(track.getSettings() as Record<string, unknown>) };
  } catch {
    return {};
  }
}

function readTrackCapabilities(track: MediaStreamTrack): Record<string, unknown> {
  if (typeof track.getCapabilities !== "function") return {};
  try {
    return { ...(track.getCapabilities() as Record<string, unknown>) };
  } catch {
    return {};
  }
}

function readStringSetting(settings: Record<string, unknown>, key: string, fallback: string): string {
  const value = settings[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function readNumberSetting(settings: Record<string, unknown>, key: string, fallback: number): number {
  const value = settings[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readNullableNumberSetting(settings: Record<string, unknown>, key: string): number | null {
  const value = settings[key];
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

function readContentHint(track: MediaStreamTrack, fallback: ContentHintOption): ContentHintOption {
  const hint = "contentHint" in track ? track.contentHint : fallback;
  if (hint === "detail" || hint === "text" || hint === "motion") return hint;
  return "";
}

function buildDefaultSurfaceLabel(displaySurface: string, trackLabel: string, seq: number): string {
  if (displaySurface === "monitor") return `Monitor ${seq}`;
  if (displaySurface === "window") return `Window ${seq}`;
  if (displaySurface === "browser") return `Tab ${seq}`;
  const trimmed = trackLabel.trim();
  if (trimmed.length > 0 && trimmed.length <= 36) return trimmed;
  return `Surface ${seq}`;
}

function createSurfaceId(seq: number): string {
  const suffix = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID().slice(0, 8) : String(Date.now());
  return `surf-${seq}-${suffix}`;
}

function summarizeCaptureOptions(config: CaptureConfig): Record<string, unknown> {
  return {
    displaySurface: config.displaySurface,
    monitorTypeSurfaces: config.monitorTypeSurfaces,
    selfBrowserSurface: config.preferCurrentTab ? "include" : config.selfBrowserSurface,
    preferCurrentTab: config.preferCurrentTab,
    surfaceSwitching: config.surfaceSwitching,
    cursor: config.cursor,
    logicalSurface: config.logicalSurface,
    requestAudio: config.requestAudio,
    systemAudio: config.requestAudio ? config.systemAudio : "off",
    windowAudio: config.requestAudio ? config.windowAudio : "off",
    suppressLocalAudioPlayback: config.requestAudio ? config.suppressLocalAudioPlayback : false,
    restrictOwnAudio: config.requestAudio ? config.restrictOwnAudio : false,
    frameRate: config.frameRate,
    maxResolution: config.maxResolution,
    focusBehavior: config.focusBehavior,
    contentHint: config.contentHint,
  };
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
