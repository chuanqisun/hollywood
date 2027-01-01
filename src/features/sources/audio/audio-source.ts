import { BehaviorSubject } from "rxjs";
import { formatError } from "../../../shared/format";
import type { MicDspSettings } from "../../../shared/media-types";
import type { PreferencesStore } from "../../preferences/preferences-store";
import { bindTrackEnded, createBaseSourceOps, createSourceId, readTrackCapabilities, readTrackSettings, stopStreamTracks } from "../shared/track-utils";
import type { AudioLiveTelemetry, AudioSourceHandle, AudioSourceState } from "../types";
import { buildMicConstraintFallbacks, buildSystemAudioDisplayOptions, DEFAULT_SYSTEM_AUDIO_OPTIONS } from "./audio-constraints";
import type { AudioEngine } from "./audio-engine";

const SYSTEM_AUDIO_DSP: MicDspSettings = {
  echoCancellation: "false",
  noiseSuppression: false,
  autoGainControl: false,
  voiceIsolation: false,
  channelCount: "auto",
  sampleRate: "auto",
};

const INITIAL_METER: AudioLiveTelemetry = { rmsDb: -96, peakDb: -96, clipCount: 0 };

export async function openMicSource(options: {
  readonly deviceId?: string;
  readonly fallbackLabel?: string;
  readonly audioEngine: AudioEngine;
  readonly preferences: PreferencesStore;
  readonly onTrackEnded?: (sourceId: string) => void;
  readonly onDeviceChanged?: () => void;
  readonly onArmOrEndChanged?: () => void;
}): Promise<AudioSourceHandle> {
  const { preferences, audioEngine } = options;
  const preOpen = preferences.resolveMic({ deviceId: options.deviceId, label: options.fallbackLabel });
  const stream = await acquireMicStream(preOpen.dsp, options.deviceId);
  const audioTrack = stream.getAudioTracks()[0];
  if (!audioTrack) {
    stopStreamTracks(stream);
    throw new Error("Microphone returned no audio track.");
  }

  const id = createSourceId("mic");
  const rawCapabilities = readTrackCapabilities(audioTrack);
  let rawSettings = readTrackSettings(audioTrack);
  const resolvedDeviceId = typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : (options.deviceId ?? "");
  const hardwareLabel = audioTrack.label || options.fallbackLabel || `Microphone ${id.split("-")[1] ?? ""}`;
  const resolved = preferences.resolveMic({ deviceId: resolvedDeviceId, label: hardwareLabel });

  if (JSON.stringify(resolved.dsp) !== JSON.stringify(preOpen.dsp)) {
    for (const c of buildMicConstraintFallbacks(resolved.dsp)) {
      try {
        await audioTrack.applyConstraints(c as MediaTrackConstraints);
        rawSettings = readTrackSettings(audioTrack);
        break;
      } catch {
        // try next
      }
    }
  }

  audioEngine.attachBranch(id, stream, resolved.gain, false);
  return createAudioSourceHandle({
    id,
    initialState: {
      id,
      kind: "mic",
      label: resolved.customLabel || hardwareLabel,
      hardwareLabel,
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities,
      rawSettings,
      hasCustomPrefs: resolved.hasDeviceOverride,
      deviceId: resolvedDeviceId,
      sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
      channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : 1,
      muted: false,
      gain: resolved.gain,
      recordProcessedGain: resolved.recordProcessedGain,
      monitorEnabled: false,
      monitorSinkId: resolved.monitorSinkId,
      audioEngine: resolved.audioEngine,
      audioMimeType: resolved.audioMimeType,
      audioBitsPerSecond: resolved.audioBitsPerSecond,
      dsp: resolved.dsp,
    },
    initialStream: stream,
    audioTrack,
    audioEngine,
    preferences,
    onTrackEnded: options.onTrackEnded,
    onDeviceChanged: options.onDeviceChanged,
    onArmOrEndChanged: options.onArmOrEndChanged,
  });
}

export function createDisplayAudioSource(options: {
  readonly audioTrack: MediaStreamTrack;
  readonly label: string;
  readonly audioEngine: AudioEngine;
  readonly preferences: PreferencesStore;
  readonly onTrackEnded?: (sourceId: string) => void;
  readonly onArmOrEndChanged?: () => void;
}): AudioSourceHandle {
  const { audioEngine, preferences } = options;
  const id = createSourceId("audio");
  const audioOnlyStream = new MediaStream([options.audioTrack]);
  const prefs = preferences.resolveSystemAudio();
  audioEngine.attachBranch(id, audioOnlyStream, prefs.gain, false);
  const rawSettings = readTrackSettings(options.audioTrack);

  return createAudioSourceHandle({
    id,
    initialState: {
      id,
      kind: "system-audio",
      label: options.label,
      hardwareLabel: options.label,
      armed: true,
      ended: false,
      recordingBytes: 0,
      error: null,
      rawCapabilities: readTrackCapabilities(options.audioTrack),
      rawSettings,
      hasCustomPrefs: preferences.hasTypeOverride("system-audio"),
      deviceId: "",
      sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
      channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : 2,
      muted: false,
      gain: prefs.gain,
      recordProcessedGain: prefs.recordProcessedGain,
      monitorEnabled: false,
      monitorSinkId: prefs.monitorSinkId,
      audioEngine: prefs.audioEngine,
      audioMimeType: prefs.audioMimeType,
      audioBitsPerSecond: prefs.audioBitsPerSecond,
      dsp: SYSTEM_AUDIO_DSP,
    },
    initialStream: audioOnlyStream,
    audioTrack: options.audioTrack,
    audioEngine,
    preferences,
    onTrackEnded: options.onTrackEnded,
    onArmOrEndChanged: options.onArmOrEndChanged,
  });
}

function createAudioSourceHandle(opts: {
  readonly id: string;
  readonly initialState: AudioSourceState;
  readonly initialStream: MediaStream;
  readonly audioTrack: MediaStreamTrack;
  readonly audioEngine: AudioEngine;
  readonly preferences: PreferencesStore;
  readonly onTrackEnded?: (sourceId: string) => void;
  readonly onDeviceChanged?: () => void;
  readonly onArmOrEndChanged?: () => void;
}): AudioSourceHandle {
  const { id, audioEngine, preferences } = opts;
  const state$ = new BehaviorSubject<AudioSourceState>(opts.initialState);
  const stream$ = new BehaviorSubject<MediaStream>(opts.initialStream);
  const meter$ = new BehaviorSubject<AudioLiveTelemetry>(INITIAL_METER);
  const baseOps = createBaseSourceOps(id, state$, stream$, {
    onTrackEnded: opts.onTrackEnded,
    onArmOrEndChanged: opts.onArmOrEndChanged,
    onDispose: () => audioEngine.detachBranch(id),
  });
  bindTrackEnded(opts.audioTrack, stream$, baseOps.markEnded);

  let lastMeterPushMs = 0;
  const identity = () => ({ deviceId: state$.value.deviceId, label: state$.value.hardwareLabel });
  const hasCustom = () => (state$.value.kind === "mic" ? preferences.resolveMic(identity()).hasDeviceOverride : preferences.hasTypeOverride("system-audio"));

  const persistPatch = (
    patch: Partial<
      Pick<AudioSourceState, "audioEngine" | "audioMimeType" | "audioBitsPerSecond" | "gain" | "recordProcessedGain" | "monitorSinkId" | "dsp">
    > & {
      readonly customLabel?: string;
    },
  ) => {
    if (state$.value.kind === "mic") {
      preferences.saveMicDevicePatch(identity(), patch);
    } else {
      const { dsp: _d, customLabel: _l, ...sysPatch } = patch;
      if (Object.keys(sysPatch).length > 0) preferences.saveSystemAudioPatch(sysPatch);
    }
  };

  const applyDspToTrack = async (nextDsp: MicDspSettings, persist: boolean): Promise<void> => {
    const track = stream$.value.getAudioTracks()[0];
    if (!track || state$.value.kind !== "mic") return;

    let applied = false;
    let lastError: unknown = null;
    for (const c of buildMicConstraintFallbacks(nextDsp)) {
      try {
        await track.applyConstraints(c as MediaTrackConstraints);
        applied = true;
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (persist) persistPatch({ dsp: nextDsp });
    const updatedSettings = readTrackSettings(track);
    const prev = state$.value;
    state$.next({
      ...prev,
      dsp: nextDsp,
      rawSettings: updatedSettings,
      sampleRate: typeof updatedSettings?.sampleRate === "number" ? updatedSettings.sampleRate : prev.sampleRate,
      channelCount: typeof updatedSettings?.channelCount === "number" ? updatedSettings.channelCount : prev.channelCount,
      error: applied ? null : `Audio constraint fallback failed: ${formatError(lastError)}`,
      hasCustomPrefs: hasCustom(),
    });
  };

  return {
    id,
    kind: opts.initialState.kind,
    state$,
    stream$,
    meter$,
    ...baseOps,

    rename(label) {
      if (state$.value.kind === "mic") persistPatch({ customLabel: label.trim() === state$.value.hardwareLabel.trim() ? "" : label });
      state$.next({ ...state$.value, label, hasCustomPrefs: hasCustom() });
    },

    async switchMicDevice(deviceId) {
      const prev = state$.value;
      if (prev.kind !== "mic") return;
      const targetPrefs = preferences.resolveMic({ deviceId });

      try {
        const newStream = await acquireMicStream(targetPrefs.dsp, deviceId || undefined);
        const audioTrack = newStream.getAudioTracks()[0];
        if (!audioTrack) {
          stopStreamTracks(newStream);
          throw new Error("Selected microphone returned no audio track.");
        }

        const oldStream = stream$.value;
        stream$.next(newStream);
        const rawSettings = readTrackSettings(audioTrack);
        const nextDeviceId = typeof rawSettings?.deviceId === "string" ? rawSettings.deviceId : deviceId;
        const nextHwLabel = audioTrack.label || prev.hardwareLabel;
        const resolved = preferences.resolveMic({ deviceId: nextDeviceId, label: nextHwLabel });

        const branch = audioEngine.attachBranch(id, newStream, resolved.gain, prev.muted);
        if (prev.monitorEnabled) void branch.setMonitor(true, resolved.monitorSinkId);
        stopStreamTracks(oldStream);
        bindTrackEnded(audioTrack, stream$, baseOps.markEnded);

        state$.next({
          ...prev,
          ...resolved,
          label: resolved.customLabel || nextHwLabel,
          hardwareLabel: nextHwLabel,
          ended: false,
          error: null,
          deviceId: nextDeviceId,
          sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
          channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : prev.channelCount,
          rawCapabilities: readTrackCapabilities(audioTrack),
          rawSettings,
          hasCustomPrefs: resolved.hasDeviceOverride,
        });
        opts.onDeviceChanged?.();
      } catch (err) {
        state$.next({ ...prev, error: `Mic switch failed: ${formatError(err)}` });
      }
    },

    async recaptureSystemAudio() {
      const prev = state$.value;
      if (prev.kind !== "system-audio") return;
      const nextOptions = { ...DEFAULT_SYSTEM_AUDIO_OPTIONS, ...preferences.snapshot$.value.app.displayAudio };
      const rawStream = await navigator.mediaDevices.getDisplayMedia(buildSystemAudioDisplayOptions(nextOptions) as DisplayMediaStreamOptions);
      const audioTrack = rawStream.getAudioTracks()[0];
      if (!audioTrack) {
        stopStreamTracks(rawStream);
        throw new Error('No audio track shared. Enable "Share tab audio" or "Share system audio" in the browser picker.');
      }
      for (const v of rawStream.getVideoTracks()) v.stop();
      const audioOnlyStream = new MediaStream([audioTrack]);

      const oldStream = stream$.value;
      stream$.next(audioOnlyStream);
      const branch = audioEngine.attachBranch(id, audioOnlyStream, prev.gain, prev.muted);
      if (prev.monitorEnabled) void branch.setMonitor(true, prev.monitorSinkId);
      stopStreamTracks(oldStream);
      bindTrackEnded(audioTrack, stream$, baseOps.markEnded);

      const rawSettings = readTrackSettings(audioTrack);
      state$.next({
        ...prev,
        label: audioTrack.label || prev.label,
        hardwareLabel: audioTrack.label || prev.hardwareLabel,
        ended: false,
        error: null,
        sampleRate: typeof rawSettings?.sampleRate === "number" ? rawSettings.sampleRate : audioEngine.getContext().sampleRate,
        channelCount: typeof rawSettings?.channelCount === "number" ? rawSettings.channelCount : prev.channelCount,
        rawCapabilities: readTrackCapabilities(audioTrack),
        rawSettings,
      });
    },

    updateRecording(patch) {
      persistPatch(patch);
      state$.next({ ...state$.value, ...patch, hasCustomPrefs: hasCustom() });
    },

    setGain(gain) {
      audioEngine.getBranch(id)?.setGain(gain, state$.value.muted);
      persistPatch({ gain });
      state$.next({ ...state$.value, gain, hasCustomPrefs: hasCustom() });
    },

    setMuted(muted) {
      audioEngine.getBranch(id)?.setGain(state$.value.gain, muted);
      state$.next({ ...state$.value, muted });
    },

    setRecordProcessed(recordProcessedGain) {
      persistPatch({ recordProcessedGain });
      state$.next({ ...state$.value, recordProcessedGain, hasCustomPrefs: hasCustom() });
    },

    setMonitor(monitorEnabled, monitorSinkId) {
      void audioEngine.getBranch(id)?.setMonitor(monitorEnabled, monitorSinkId);
      persistPatch({ monitorSinkId });
      state$.next({ ...state$.value, monitorEnabled, monitorSinkId, hasCustomPrefs: hasCustom() });
    },

    applyDsp: (dsp) => applyDspToTrack(dsp, true),

    sampleMeter(nowMs) {
      const branch = audioEngine.getBranch(id);
      if (!branch) return null;
      const reading = branch.sampleMeter();
      if (nowMs - lastMeterPushMs >= 120 || reading.clipped) {
        lastMeterPushMs = nowMs;
        const prev = meter$.value;
        meter$.next({ rmsDb: reading.rmsDb, peakDb: reading.peakDb, clipCount: reading.clipped ? prev.clipCount + 1 : prev.clipCount });
      }
      return reading;
    },

    resetClips() {
      if (meter$.value.clipCount > 0) meter$.next({ ...meter$.value, clipCount: 0 });
    },

    saveAsTypeDefault() {
      const s = state$.value;
      if (s.kind !== "mic") return;
      preferences.promoteMicToDefault(identity(), {
        audioEngine: s.audioEngine,
        audioMimeType: s.audioMimeType,
        audioBitsPerSecond: s.audioBitsPerSecond,
        gain: s.gain,
        recordProcessedGain: s.recordProcessedGain,
        monitorSinkId: s.monitorSinkId,
        dsp: s.dsp,
      });
      state$.next({ ...state$.value, hasCustomPrefs: hasCustom() });
    },

    async resetToDefaults() {
      const prev = state$.value;
      const isMic = prev.kind === "mic";
      let micDsp: MicDspSettings | null = null;
      let defaults;
      if (isMic) {
        preferences.resetMicDevice(identity());
        const resolvedMic = preferences.resolveMic(identity());
        micDsp = resolvedMic.dsp;
        defaults = resolvedMic;
      } else {
        preferences.resetSystemAudio();
        defaults = preferences.resolveSystemAudio();
      }

      audioEngine.getBranch(id)?.setGain(defaults.gain, prev.muted);
      if (prev.monitorEnabled) void audioEngine.getBranch(id)?.setMonitor(true, defaults.monitorSinkId);
      state$.next({
        ...prev,
        label: isMic ? prev.hardwareLabel : prev.label,
        gain: defaults.gain,
        recordProcessedGain: defaults.recordProcessedGain,
        monitorSinkId: defaults.monitorSinkId,
        audioEngine: defaults.audioEngine,
        audioMimeType: defaults.audioMimeType,
        audioBitsPerSecond: defaults.audioBitsPerSecond,
        hasCustomPrefs: false,
      });
      if (micDsp) await applyDspToTrack(micDsp, false);
    },
  };
}

async function acquireMicStream(dsp: MicDspSettings, deviceId?: string): Promise<MediaStream> {
  let lastError: unknown = null;
  for (const audioConstraints of buildMicConstraintFallbacks(dsp, deviceId)) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints as MediaTrackConstraints, video: false });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to open microphone.");
}
