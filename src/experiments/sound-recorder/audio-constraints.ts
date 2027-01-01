import type { DisplayCaptureOptions, EchoCancellationMode, MicConstraintSettings } from "./types";

export const DEFAULT_MIC_CONSTRAINTS: MicConstraintSettings = {
  deviceId: "",
  echoCancellation: "false",
  noiseSuppression: false,
  autoGainControl: false,
  voiceIsolation: false,
  channelCount: "auto",
  sampleRate: "auto",
  sampleSize: "auto",
  latency: "auto",
};

export const DEFAULT_DISPLAY_OPTIONS: DisplayCaptureOptions = {
  systemAudio: "include",
  windowAudio: "window",
  suppressLocalAudioPlayback: false,
  restrictOwnAudio: true,
  selfBrowserSurface: "exclude",
  preferCurrentTab: false,
};

export interface BuildMicConstraintsOptions {
  readonly supported?: Record<string, boolean>;
  readonly fallbackBooleanEcho?: boolean;
  readonly omitExtendedKeys?: boolean;
}

export interface ApplyConstraintsResult {
  readonly appliedSettings: Record<string, unknown>;
  readonly statusMessage: string;
  readonly warning: string | null;
}

export interface TrackLike {
  applyConstraints: (constraints?: MediaTrackConstraints) => Promise<void>;
  getSettings?: () => MediaTrackSettings;
  getCapabilities?: () => MediaTrackCapabilities;
}

export function parseEchoCancellationValue(mode: EchoCancellationMode, fallbackBoolean = false): boolean | "remote-only" | "all" {
  if (mode === "false") return false;
  if (mode === "true") return true;
  if (fallbackBoolean) return true;
  return mode;
}

export function buildMicTrackConstraints(settings: MicConstraintSettings, options: BuildMicConstraintsOptions = {}): MediaTrackConstraints {
  const { supported, fallbackBooleanEcho = false, omitExtendedKeys = false } = options;
  const allowKey = (key: string): boolean => !supported || supported[key] !== false;

  const constraints: Record<string, unknown> = {};

  if (settings.deviceId) {
    constraints.deviceId = { exact: settings.deviceId };
  }

  if (allowKey("echoCancellation")) {
    constraints.echoCancellation = parseEchoCancellationValue(settings.echoCancellation, fallbackBooleanEcho);
  }
  if (allowKey("noiseSuppression")) {
    constraints.noiseSuppression = settings.noiseSuppression;
  }
  if (allowKey("autoGainControl")) {
    constraints.autoGainControl = settings.autoGainControl;
  }

  if (!omitExtendedKeys && allowKey("voiceIsolation")) {
    constraints.voiceIsolation = settings.voiceIsolation;
  }

  if (settings.channelCount !== "auto" && allowKey("channelCount")) {
    constraints.channelCount = { ideal: settings.channelCount };
  }
  if (settings.sampleRate !== "auto" && allowKey("sampleRate")) {
    constraints.sampleRate = { ideal: settings.sampleRate };
  }
  if (settings.sampleSize !== "auto" && allowKey("sampleSize")) {
    constraints.sampleSize = { ideal: settings.sampleSize };
  }
  if (!omitExtendedKeys && settings.latency !== "auto" && allowKey("latency")) {
    constraints.latency = { ideal: settings.latency };
  }

  return constraints as MediaTrackConstraints;
}

export function buildDisplayMediaOptions(options: DisplayCaptureOptions): Record<string, unknown> {
  return {
    video: true,
    audio: {
      suppressLocalAudioPlayback: options.suppressLocalAudioPlayback,
      restrictOwnAudio: options.restrictOwnAudio,
      autoGainControl: false,
      noiseSuppression: false,
      echoCancellation: false,
    },
    systemAudio: options.systemAudio,
    windowAudio: options.windowAudio,
    selfBrowserSurface: options.selfBrowserSurface,
    preferCurrentTab: options.preferCurrentTab,
  };
}

export function extractSafeTrackSettings(track: TrackLike): Record<string, unknown> {
  try {
    const raw = track.getSettings?.();
    return raw ? { ...(raw as Record<string, unknown>) } : {};
  } catch {
    return {};
  }
}

export function extractSafeTrackCapabilities(track: TrackLike): Record<string, unknown> {
  try {
    const raw = track.getCapabilities?.();
    return raw ? { ...(raw as Record<string, unknown>) } : {};
  } catch {
    return {};
  }
}

export async function applyMicConstraintsWithFallback(
  track: TrackLike,
  settings: MicConstraintSettings,
  supported?: Record<string, boolean>,
): Promise<ApplyConstraintsResult> {
  const attempts: Array<{ label: string; warning: string | null; constraints: MediaTrackConstraints }> = [
    {
      label: "Applied requested constraints",
      warning: null,
      constraints: buildMicTrackConstraints(settings, { supported }),
    },
  ];

  const usesStringEcho = settings.echoCancellation === "remote-only" || settings.echoCancellation === "all";
  if (usesStringEcho) {
    attempts.push({
      label: "Applied with boolean echoCancellation fallback",
      warning: `Browser rejected echoCancellation="${settings.echoCancellation}"; fell back to echoCancellation=true.`,
      constraints: buildMicTrackConstraints(settings, { supported, fallbackBooleanEcho: true }),
    });
  }

  attempts.push({
    label: "Applied with core audio constraints fallback",
    warning: "Browser rejected extended constraints (e.g. voiceIsolation/latency/string echoCancellation); fell back to core DSP constraints.",
    constraints: buildMicTrackConstraints(settings, { supported, fallbackBooleanEcho: true, omitExtendedKeys: true }),
  });

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      await track.applyConstraints(attempt.constraints);
      return {
        appliedSettings: extractSafeTrackSettings(track),
        statusMessage: attempt.label,
        warning: attempt.warning,
      };
    } catch (error) {
      lastError = error;
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Failed to apply constraints: ${message}`);
}
