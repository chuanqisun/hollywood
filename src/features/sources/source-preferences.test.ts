import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { createMemoryKeyValueStore } from "../preferences/kv-store";
import { createPreferencesStore } from "../preferences/preferences-store";
import { RAW_LOOPBACK_MIC_DSP } from "./audio/audio-constraints";
import type { AudioEngine } from "./audio/audio-engine";
import { openMicSource } from "./audio/audio-source";
import { openCameraSource } from "./camera/camera-source";
import { openScreenSource } from "./screen/screen-source";

const CAPS: EnvironmentCapabilities = {
  getDisplayMedia: true,
  setSinkId: true,
  selectAudioOutput: false,
  showDirectoryPicker: true,
  videoMimeTypes: ["video/webm;codecs=vp9,opus", "video/webm"],
  audioMimeTypes: ["audio/webm;codecs=opus"],
};

function makeFakeTrack(opts: { kind: "video" | "audio"; label: string; settings: Record<string, unknown>; capabilities?: Record<string, unknown> }) {
  const listeners = new Map<string, (() => void)[]>();
  const appliedConstraints: unknown[] = [];
  let currentSettings = { ...opts.settings };
  const track = {
    id: `t-${Math.random().toString(36).slice(2, 6)}`,
    kind: opts.kind,
    label: opts.label,
    readyState: "live",
    contentHint: "",
    appliedConstraints,
    getSettings: () => ({ ...currentSettings }),
    getCapabilities: () => opts.capabilities ?? {},
    async applyConstraints(c: Record<string, unknown>) {
      appliedConstraints.push(c);
      if (Array.isArray(c.advanced)) {
        for (const adv of c.advanced) currentSettings = { ...currentSettings, ...(adv as Record<string, unknown>) };
      } else {
        for (const [k, v] of Object.entries(c)) {
          if (v && typeof v === "object" && ("exact" in v || "ideal" in v)) {
            currentSettings[k] = (v as { exact?: unknown; ideal?: unknown }).exact ?? (v as { ideal?: unknown }).ideal;
          } else {
            currentSettings[k] = v;
          }
        }
      }
    },
    addEventListener: (type: string, fn: () => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    stop: vi.fn(),
  };
  return track;
}

function makeFakeStream(tracks: ReturnType<typeof makeFakeTrack>[]): MediaStream {
  return {
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getTracks: () => tracks,
  } as unknown as MediaStream;
}

function makeFakeAudioEngine(): AudioEngine {
  const gains = new Map<string, { gain: number; muted: boolean }>();
  return {
    getContext: () => ({ sampleRate: 48000 }) as unknown as AudioContext,
    attachBranch(id, _stream, initialGain, muted) {
      gains.set(id, { gain: initialGain, muted });
      return {
        sourceId: id,
        processedStream: {} as MediaStream,
        frequencyBinCount: 1024,
        sampleRate: 48000,
        setGain(g, m) {
          gains.set(id, { gain: g, muted: m });
        },
        async setMonitor() {},
        sampleMeter: () => ({ rms: 0, peak: 0, rmsDb: -96, peakDb: -96, clipped: false }),
        getFrequencyDb() {},
        dispose() {},
      };
    },
    getBranch(id) {
      if (!gains.has(id)) return undefined;
      return {
        sourceId: id,
        processedStream: {} as MediaStream,
        frequencyBinCount: 1024,
        sampleRate: 48000,
        setGain(g, m) {
          gains.set(id, { gain: g, muted: m });
        },
        async setMonitor() {},
        sampleMeter: () => ({ rms: 0, peak: 0, rmsDb: -96, peakDb: -96, clipped: false }),
        getFrequencyDb() {},
        dispose() {},
      };
    },
    detachBranch: (id) => void gains.delete(id),
    createWavRecorder: vi.fn(),
    dispose: vi.fn(),
  };
}

describe("source controller preference persistence & reset integration", () => {
  const originalNavigator = globalThis.navigator;
  const originalMediaStream = globalThis.MediaStream;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
    Object.defineProperty(globalThis, "MediaStream", { value: originalMediaStream, configurable: true });
  });

  it("restores saved per-device camera overrides on reopen and resets cleanly via escape hatch", async () => {
    const kv = createMemoryKeyValueStore();
    const prefs = createPreferencesStore({ capabilities: CAPS, kv });
    await prefs.ready;

    const getUserMedia = vi.fn();
    Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: { getUserMedia } }, configurable: true });

    const track1 = makeFakeTrack({
      kind: "video",
      label: "Logitech BRIO",
      settings: { deviceId: "brio-1", width: 1920, height: 1080, frameRate: 30, focusMode: "continuous" },
      capabilities: { focusMode: ["continuous", "manual"], focusDistance: { min: 0.1, max: 5, step: 0.1 } },
    });
    getUserMedia.mockResolvedValueOnce(makeFakeStream([track1]));

    const cam = await openCameraSource({ deviceId: "brio-1", preferences: prefs });
    expect(cam.state$.value.hasCustomPrefs).toBe(false);

    // User customizes name, transform, bitrate, and manual focus
    cam.rename("Overhead Cam");
    cam.setTransform({ flipH: true, flipV: false, rotation: 90 });
    cam.updateRecording({ videoBitsPerSecond: 20_000_000 });
    await cam.applyControl("focusDistance", 0.5);
    expect(cam.state$.value.hasCustomPrefs).toBe(true);
    cam.dispose();
    await prefs.flush();

    // Reopen same device in a brand-new session backed by the same KV store
    const reloadedPrefs = createPreferencesStore({ capabilities: CAPS, kv });
    await reloadedPrefs.ready;

    const track2 = makeFakeTrack({
      kind: "video",
      label: "Logitech BRIO",
      settings: { deviceId: "brio-1", width: 1920, height: 1080, frameRate: 30, focusMode: "continuous" },
      capabilities: { focusMode: ["continuous", "manual"], focusDistance: { min: 0.1, max: 5, step: 0.1 } },
    });
    getUserMedia.mockResolvedValueOnce(makeFakeStream([track2]));

    const reopened = await openCameraSource({ deviceId: "brio-1", preferences: reloadedPrefs });
    expect(reopened.state$.value.label).toBe("Overhead Cam");
    expect(reopened.state$.value.transform).toEqual({ flipH: true, flipV: false, rotation: 90 });
    expect(reopened.state$.value.videoBitsPerSecond).toBe(20_000_000);
    expect(reopened.state$.value.controls.focusDistance).toBe(0.5);
    expect(reopened.state$.value.controls.focusMode).toBe("manual");
    expect(reopened.state$.value.hasCustomPrefs).toBe(true);

    // Escape hatch resets to Camera defaults and restores hardware name & auto focus
    await reopened.resetToDefaults();
    expect(reopened.state$.value.hasCustomPrefs).toBe(false);
    expect(reopened.state$.value.label).toBe("Logitech BRIO");
    expect(reopened.state$.value.transform).toEqual({ flipH: false, flipV: false, rotation: 0 });
    expect(reopened.state$.value.videoBitsPerSecond).toBe(12_000_000);
    expect(reopened.state$.value.controls.focusMode).toBe("continuous");
    reopened.dispose();
  });

  it("remembers per-device mic DSP & format preferences and resets back to smart defaults", async () => {
    const kv = createMemoryKeyValueStore();
    const prefs = createPreferencesStore({ capabilities: CAPS, kv });
    await prefs.ready;
    const audioEngine = makeFakeAudioEngine();

    const getUserMedia = vi.fn();
    Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: { getUserMedia } }, configurable: true });

    const track1 = makeFakeTrack({ kind: "audio", label: "PipeWire Loopback", settings: { deviceId: "pw-1", sampleRate: 48000, channelCount: 1 } });
    getUserMedia.mockResolvedValueOnce(makeFakeStream([track1]));

    const mic = await openMicSource({ deviceId: "pw-1", audioEngine, preferences: prefs });
    await mic.applyDsp(RAW_LOOPBACK_MIC_DSP);
    mic.updateRecording({ audioEngine: "wav-32f" });
    mic.setGain(1.5);
    expect(mic.state$.value.hasCustomPrefs).toBe(true);
    mic.dispose();
    await prefs.flush();

    // Next open requests getUserMedia directly with the remembered Raw Stereo DSP constraints
    const track2 = makeFakeTrack({ kind: "audio", label: "PipeWire Loopback", settings: { deviceId: "pw-1", sampleRate: 48000, channelCount: 2 } });
    getUserMedia.mockResolvedValueOnce(makeFakeStream([track2]));

    const reloaded = createPreferencesStore({ capabilities: CAPS, kv });
    await reloaded.ready;
    const reopened = await openMicSource({ deviceId: "pw-1", audioEngine, preferences: reloaded });

    const requestedAudio = (getUserMedia.mock.calls[1][0] as { audio: Record<string, unknown> }).audio;
    expect(requestedAudio.echoCancellation).toBe(false);
    expect(requestedAudio.channelCount).toEqual({ ideal: 2 });
    expect(reopened.state$.value.audioEngine).toBe("wav-32f");
    expect(reopened.state$.value.gain).toBe(1.5);

    await reopened.resetToDefaults();
    expect(reopened.state$.value.hasCustomPrefs).toBe(false);
    expect(reopened.state$.value.audioEngine).toBe("wav-16");
    expect(reopened.state$.value.gain).toBe(1);
    expect(reopened.state$.value.dsp.noiseSuppression).toBe(true);
    reopened.dispose();
  });

  it("remembers screen content hint and bitrate across captures and resets to smart defaults", async () => {
    const kv = createMemoryKeyValueStore();
    const prefs = createPreferencesStore({ capabilities: CAPS, kv });
    await prefs.ready;
    const audioEngine = makeFakeAudioEngine();

    Object.defineProperty(globalThis, "MediaStream", {
      value: class FakeMediaStream {
        private tracks: ReturnType<typeof makeFakeTrack>[];
        constructor(tracks: ReturnType<typeof makeFakeTrack>[] = []) {
          this.tracks = tracks;
        }
        getVideoTracks() {
          return this.tracks.filter((t) => t.kind === "video");
        }
        getAudioTracks() {
          return this.tracks.filter((t) => t.kind === "audio");
        }
        getTracks() {
          return this.tracks;
        }
      },
      configurable: true,
    });

    const getDisplayMedia = vi.fn();
    Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: { getDisplayMedia } }, configurable: true });

    const t1 = makeFakeTrack({ kind: "video", label: "IDE", settings: { displaySurface: "window", width: 1920, height: 1080, frameRate: 60 } });
    getDisplayMedia.mockResolvedValueOnce(makeFakeStream([t1]));

    const first = await openScreenSource({ audioEngine, preferences: prefs });
    first.screen.setContentHint("text");
    first.screen.updateRecording({ videoBitsPerSecond: 20_000_000 });
    expect(t1.contentHint).toBe("text");
    first.screen.dispose();
    await prefs.flush();

    const t2 = makeFakeTrack({ kind: "video", label: "Terminal", settings: { displaySurface: "window", width: 1920, height: 1080, frameRate: 60 } });
    getDisplayMedia.mockResolvedValueOnce(makeFakeStream([t2]));

    const reloaded = createPreferencesStore({ capabilities: CAPS, kv });
    await reloaded.ready;
    const second = await openScreenSource({ audioEngine, preferences: reloaded });
    expect(second.screen.state$.value.contentHint).toBe("text");
    expect(second.screen.state$.value.videoBitsPerSecond).toBe(20_000_000);
    expect(t2.contentHint).toBe("text");

    second.screen.resetToDefaults();
    expect(second.screen.state$.value.hasCustomPrefs).toBe(false);
    expect(second.screen.state$.value.contentHint).toBe("");
    expect(second.screen.state$.value.videoBitsPerSecond).toBe(12_000_000);
    expect(t2.contentHint).toBe("");
    second.screen.dispose();
  });
});
