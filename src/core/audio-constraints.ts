import type { EchoCancellationMode, MicDspSettings, SystemAudioOptionsInput } from "./types";

export const DEFAULT_MIC_DSP: MicDspSettings = {
  echoCancellation: "true",
  noiseSuppression: true,
  autoGainControl: true,
  voiceIsolation: false,
  channelCount: "auto",
  sampleRate: "auto",
};

/**
 * Clean stereo preset with all voice DSP disabled — ideal for Linux PipeWire/PulseAudio
 * virtual loopback devices (or line-in / music capture) routed through `+ Mic`.
 */
export const RAW_LOOPBACK_MIC_DSP: MicDspSettings = {
  echoCancellation: "false",
  noiseSuppression: false,
  autoGainControl: false,
  voiceIsolation: false,
  channelCount: 2,
  sampleRate: 48000,
};

export const DEFAULT_SYSTEM_AUDIO_OPTIONS: SystemAudioOptionsInput = {
  systemAudio: "include",
  windowAudio: "window",
  suppressLocalAudioPlayback: false,
  restrictOwnAudio: true,
};

export function toEchoCancellationValue(mode: EchoCancellationMode): boolean | "remote-only" | "all" {
  if (mode === "false") return false;
  if (mode === "true") return true;
  return mode;
}

export function buildMicConstraints(dsp: MicDspSettings, deviceId?: string): Record<string, unknown> {
  const constraints: Record<string, unknown> = {
    echoCancellation: toEchoCancellationValue(dsp.echoCancellation),
    noiseSuppression: dsp.noiseSuppression,
    autoGainControl: dsp.autoGainControl,
  };
  if (deviceId) constraints.deviceId = { exact: deviceId };
  if (dsp.voiceIsolation) constraints.voiceIsolation = true;
  if (dsp.channelCount !== "auto") constraints.channelCount = { ideal: dsp.channelCount };
  if (dsp.sampleRate !== "auto") constraints.sampleRate = { ideal: dsp.sampleRate };
  return constraints;
}

/**
 * Produces an ordered fallback sequence so strict/experimental audio constraints
 * (e.g. `echoCancellation: "remote-only"` or `voiceIsolation`) degrade cleanly.
 */
export function buildMicConstraintFallbacks(dsp: MicDspSettings, deviceId?: string): readonly Record<string, unknown>[] {
  const primary = buildMicConstraints(dsp, deviceId);
  const attempts: Record<string, unknown>[] = [primary];

  const hasExperimental = dsp.voiceIsolation || dsp.echoCancellation === "remote-only" || dsp.echoCancellation === "all";
  if (hasExperimental) {
    const standard: Record<string, unknown> = {
      echoCancellation: dsp.echoCancellation !== "false",
      noiseSuppression: dsp.noiseSuppression,
      autoGainControl: dsp.autoGainControl,
    };
    if (deviceId) standard.deviceId = { exact: deviceId };
    if (dsp.channelCount !== "auto") standard.channelCount = { ideal: dsp.channelCount };
    if (dsp.sampleRate !== "auto") standard.sampleRate = { ideal: dsp.sampleRate };
    attempts.push(standard);
  }

  if (deviceId) {
    attempts.push({ deviceId: { exact: deviceId } });
  }
  return attempts;
}

export function buildSystemAudioDisplayOptions(options: SystemAudioOptionsInput): Record<string, unknown> {
  return {
    video: true,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: options.suppressLocalAudioPlayback,
      restrictOwnAudio: options.restrictOwnAudio,
    },
    systemAudio: options.systemAudio,
    windowAudio: options.windowAudio,
    selfBrowserSurface: "exclude",
  };
}
