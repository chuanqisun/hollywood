import type { CapabilityReport } from "./types";

export const PROBED_AUDIO_CONSTRAINTS = [
  "autoGainControl",
  "noiseSuppression",
  "echoCancellation",
  "voiceIsolation",
  "channelCount",
  "sampleRate",
  "sampleSize",
  "latency",
  "restrictOwnAudio",
  "suppressLocalAudioPlayback",
  "deviceId",
  "groupId",
] as const;

export const PROBED_MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"] as const;

export interface ProbeEnvironment {
  readonly mediaDevices?: {
    getSupportedConstraints?: () => Record<string, boolean | undefined>;
    selectAudioOutput?: unknown;
    getDisplayMedia?: unknown;
  };
  readonly mediaRecorder?: {
    isTypeSupported?: (mimeType: string) => boolean;
  };
  readonly audioContextCtor?: { prototype?: Record<string, unknown> };
  readonly audioWorkletCtor?: unknown;
  readonly htmlMediaElementCtor?: { prototype?: Record<string, unknown> };
  readonly showDirectoryPicker?: unknown;
  readonly storageGetDirectory?: unknown;
  readonly audioEncoderCtor?: unknown;
}

export function probeCapabilities(env: ProbeEnvironment = getBrowserProbeEnvironment()): CapabilityReport {
  const rawSupported = safeCall(() => env.mediaDevices?.getSupportedConstraints?.()) ?? {};
  const supportedConstraints: Record<string, boolean> = {};
  for (const key of PROBED_AUDIO_CONSTRAINTS) {
    supportedConstraints[key] = Boolean(rawSupported[key]);
  }

  const mimeTypes = PROBED_MIME_TYPES.map((mimeType) => ({
    mimeType,
    supported: Boolean(safeCall(() => env.mediaRecorder?.isTypeSupported?.(mimeType))),
  }));

  const apis = {
    audioContext: Boolean(env.audioContextCtor),
    audioWorklet: Boolean(env.audioWorkletCtor),
    audioContextSetSinkId: typeof env.audioContextCtor?.prototype?.setSinkId === "function",
    htmlMediaElementSetSinkId: typeof env.htmlMediaElementCtor?.prototype?.setSinkId === "function",
    selectAudioOutput: typeof env.mediaDevices?.selectAudioOutput === "function",
    showDirectoryPicker: typeof env.showDirectoryPicker === "function",
    opfs: typeof env.storageGetDirectory === "function",
    audioEncoder: typeof env.audioEncoderCtor === "function",
    mediaRecorder: Boolean(env.mediaRecorder),
    getDisplayMedia: typeof env.mediaDevices?.getDisplayMedia === "function",
  };

  return {
    supportedConstraints,
    mimeTypes,
    apis,
  };
}

export function getDefaultSupportedMimeType(report: CapabilityReport): string {
  const supported = report.mimeTypes.find((entry) => entry.supported);
  return supported ? supported.mimeType : "";
}

function getBrowserProbeEnvironment(): ProbeEnvironment {
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as Record<string, unknown>) : undefined;
  const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
  const g = globalThis as unknown as Record<string, unknown>;
  const storage = nav?.storage as Record<string, unknown> | undefined;

  return {
    mediaDevices: nav?.mediaDevices as ProbeEnvironment["mediaDevices"],
    mediaRecorder: g.MediaRecorder as ProbeEnvironment["mediaRecorder"],
    audioContextCtor: (g.AudioContext ?? g.webkitAudioContext) as ProbeEnvironment["audioContextCtor"],
    audioWorkletCtor: g.AudioWorklet,
    htmlMediaElementCtor: g.HTMLMediaElement as ProbeEnvironment["htmlMediaElementCtor"],
    showDirectoryPicker: win?.showDirectoryPicker,
    storageGetDirectory: storage?.getDirectory,
    audioEncoderCtor: g.AudioEncoder,
  };
}

function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
