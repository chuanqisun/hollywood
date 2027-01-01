import { BehaviorSubject } from "rxjs";
import { describe, expect, it } from "vitest";
import { createMemoryVaultStorage } from "./output-feed";
import {
  createParallelRecorder,
  planParallelStemJobs,
  type PlannedStemJob,
  type StemRecorderCallbacks,
  type StemRecorderFactory,
  type StemRecorderInstance,
} from "./parallel-recorder";
import { DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./screen-options";
import { IDENTITY_TRANSFORM } from "./transform";
import type { AudioSourceState, CameraSourceState, ScreenSourceState, SourceEntry, SourceState } from "./types";
import { buildWavHeader } from "./wav-encoder";

function makeFakeStream(options?: { audioTracks?: number; videoTracks?: number }): MediaStream {
  const audioTracks = Array.from({ length: options?.audioTracks ?? 0 }, (_, i) => ({ id: `a${i}` }));
  const videoTracks = Array.from({ length: options?.videoTracks ?? 0 }, (_, i) => ({ id: `v${i}` }));
  return {
    getAudioTracks: () => audioTracks,
    getVideoTracks: () => videoTracks,
    getTracks: () => [...videoTracks, ...audioTracks],
  } as unknown as MediaStream;
}

function makeCamera(id: string, label: string, overrides?: Partial<CameraSourceState>): SourceEntry {
  const state: CameraSourceState = {
    id,
    kind: "camera",
    label,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    deviceId: id,
    requestPtz: false,
    width: 1920,
    height: 1080,
    frameRate: 60,
    droppedFrames: 0,
    pausePreviewOnRec: false,
    videoMimeType: "video/webm;codecs=vp9,opus",
    videoBitsPerSecond: 12_000_000,
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    controls: {},
    photoCapabilities: null,
    photoSettings: {},
    photoFormat: "image/png",
    photoQuality: 0.92,
    photoApplyTransform: true,
    photoEngine: "auto",
    lastSnapAt: null,
    ...overrides,
  };
  return { id, kind: "camera", state$: new BehaviorSubject<SourceState>(state), stream$: new BehaviorSubject(makeFakeStream({ videoTracks: 1 })) };
}

function makeScreen(id: string, label: string, overrides?: Partial<ScreenSourceState>): SourceEntry {
  const state: ScreenSourceState = {
    id,
    kind: "screen",
    label,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    displaySurface: "window",
    width: 2560,
    height: 1440,
    frameRate: 60,
    droppedFrames: 0,
    pausePreviewOnRec: false,
    captureOptions: DEFAULT_SCREEN_CAPTURE_OPTIONS,
    videoMimeType: "video/webm;codecs=vp9,opus",
    videoBitsPerSecond: 8_000_000,
    contentHint: "text",
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    photoFormat: "image/png",
    zoomLevel: null,
    canControlZoom: false,
    ...overrides,
  };
  return {
    id,
    kind: "screen",
    state$: new BehaviorSubject<SourceState>(state),
    stream$: new BehaviorSubject(makeFakeStream({ videoTracks: 1 })),
  };
}

function makeMic(id: string, label: string, armed = true, overrides?: Partial<AudioSourceState>): SourceEntry {
  const state: AudioSourceState = {
    id,
    kind: "mic",
    label,
    armed,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    deviceId: id,
    sampleRate: 48000,
    channelCount: 1,
    muted: false,
    gain: 1,
    recordProcessedGain: false,
    monitorEnabled: false,
    monitorSinkId: "",
    audioEngine: "wav-16",
    audioMimeType: "audio/webm;codecs=opus",
    audioBitsPerSecond: 192_000,
    dsp: {
      echoCancellation: "true",
      noiseSuppression: true,
      autoGainControl: true,
      voiceIsolation: false,
      channelCount: "auto",
      sampleRate: "auto",
    },
    clipCount: 0,
    peakDb: -96,
    rmsDb: -96,
    ...overrides,
  };
  return { id, kind: "mic", state$: new BehaviorSubject<SourceState>(state), stream$: new BehaviorSubject(makeFakeStream({ audioTracks: 1 })) };
}

describe("planParallelStemJobs", () => {
  it("respects heterogeneous per-source codecs, bitrates, and audio engines in a single parallel session", () => {
    const cam1 = makeCamera("c1", "Face Cam", {
      videoMimeType: "video/webm;codecs=vp9,opus",
      videoBitsPerSecond: 20_000_000,
      transform: { flipH: true, flipV: false, rotation: 90 },
    });
    const cam2 = makeCamera("c2", "Face Cam", {
      videoMimeType: "video/mp4;codecs=avc1.640028,mp4a.40.2",
      videoBitsPerSecond: 8_000_000,
    });
    const screen = makeScreen("s1", "IDE Window");
    const tabAudio = makeMic("a1", "IDE Window (Audio)", true, { kind: "system-audio", audioEngine: "wav-32f" });
    const micDisarmed = makeMic("m1", "Disarmed Mic", false);
    const micOpus = makeMic("m2", "Desk Mic", true, {
      audioEngine: "media-recorder",
      audioMimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 256_000,
    });

    const jobs = planParallelStemJobs([cam1, cam2, screen, tabAudio, micDisarmed, micOpus], "20270101-120000", () => true);

    expect(jobs).toHaveLength(5);
    expect(jobs.map((j) => j.filename)).toEqual([
      "20270101-120000_face-cam.webm",
      "20270101-120000_face-cam.mp4",
      "20270101-120000_ide-window.webm",
      "20270101-120000_ide-window-audio.wav",
      "20270101-120000_desk-mic.webm",
    ]);

    expect(jobs[0].bitsPerSecond).toBe(20_000_000);
    expect(jobs[0].ffmpegFilter).toBe("hflip,transpose=1");
    expect(jobs[1].bitsPerSecond).toBe(8_000_000);
    expect(jobs[1].mimeType).toBe("video/mp4;codecs=avc1.640028");
    expect(jobs[2].trackKind).toBe("video");
    expect(jobs[2].mimeType).toBe("video/webm;codecs=vp9");
    expect(jobs[3].engine).toBe("wav-32f");
    expect(jobs[4].engine).toBe("media-recorder");
    expect(jobs[4].bitsPerSecond).toBe(256_000);
  });

  it("supports audio-only recording after user removes the screen item", () => {
    const tabAudioOnly = makeMic("a1", "YouTube (Audio)", true, { kind: "system-audio", audioEngine: "wav-16" });
    const jobs = planParallelStemJobs([tabAudioOnly], "sess", () => true);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].trackKind).toBe("audio");
    expect(jobs[0].filename).toBe("sess_youtube-audio.wav");
  });
});

describe("createParallelRecorder", () => {
  function createFakeFactory() {
    const instances: { job: PlannedStemJob; callbacks: StemRecorderCallbacks; state: string; stopped: boolean }[] = [];

    const factory: StemRecorderFactory = {
      async create(_entry, job, callbacks): Promise<StemRecorderInstance> {
        const record = { job, callbacks, state: "created", stopped: false };
        instances.push(record);
        return {
          start() {
            record.state = "recording";
            if (job.engine === "media-recorder") {
              callbacks.onChunk(new Blob([new Uint8Array(128)], { type: job.mimeType }));
            } else {
              // Simulate streaming WAV: 44-byte placeholder header + 256 bytes of PCM
              callbacks.onChunk(buildWavHeader(0, 1, 48000, 16));
              callbacks.onChunk(new Uint8Array(256).fill(7));
              callbacks.onProgressBytes(300);
            }
          },
          pause() {
            record.state = "paused";
          },
          resume() {
            record.state = "recording";
          },
          async stop() {
            record.state = "stopped";
            record.stopped = true;
            if (job.engine !== "media-recorder") {
              return {
                blob: null,
                headerPatch: buildWavHeader(128, 1, 48000, 16),
                sizeBytes: 300,
                mimeType: "audio/wav",
                sampleRate: 48000,
                channelCount: 1,
                waveformPeaks: [0.2, 0.8, 0.4],
              };
            }
            return {
              blob: null,
              sizeBytes: 128,
              mimeType: job.mimeType,
              thumbnailDataUrl: job.trackKind !== "audio" ? "data:image/jpeg;base64,thumb" : null,
            };
          },
        };
      },
    };

    return { factory, instances };
  }

  it("records parallel stems to vault with pause/resume elapsed time, thumbnails, waveforms, and early stop", async () => {
    let clock = 1_700_000_000_000;
    const { factory, instances } = createFakeFactory();
    const vault = createMemoryVaultStorage();
    const progressCalls: number[] = [];

    const controller = createParallelRecorder({
      factory,
      now: () => clock,
      isMimeSupported: () => true,
      onProgress: (p) => progressCalls.push(p.totalBytes),
    });

    const cam = makeCamera("c1", "Cam A");
    const screen = makeScreen("s1", "Browser");
    const tabAudio = makeMic("a1", "Browser (Audio)", true, { kind: "system-audio" });
    const mic = makeMic("m1", "Mic 1");

    const started = await controller.start([cam, screen, tabAudio, mic], { timesliceMs: 500, vault });
    expect(started.stemCount).toBe(4);
    expect(controller.isActive()).toBe(true);

    clock += 3000;
    expect(controller.getElapsedMs()).toBe(3000);

    controller.pause();
    expect(instances.every((i) => i.state === "paused")).toBe(true);
    clock += 2000;
    expect(controller.getElapsedMs()).toBe(3000);

    controller.resume();
    clock += 1000;
    expect(controller.getElapsedMs()).toBe(4000);

    await controller.finishSourceEarly("s1");
    expect(instances.filter((i) => i.job.sourceId === "s1").every((i) => i.stopped)).toBe(true);
    expect(instances.filter((i) => i.job.sourceId !== "s1").every((i) => !i.stopped)).toBe(true);

    clock += 2000;
    const take = await controller.stop();
    expect(controller.isActive()).toBe(false);
    expect(take).not.toBeNull();
    expect(take!.durationMs).toBe(6000);
    expect(take!.stems).toHaveLength(4);
    expect(take!.stems.every((s) => s.opfsPath !== null)).toBe(true);
    expect(take!.stems[0].thumbnailDataUrl).toBe("data:image/jpeg;base64,thumb");
    expect(take!.stems[3].waveformPeaks).toEqual([0.2, 0.8, 0.4]);
    expect(progressCalls.length).toBeGreaterThan(0);

    // Verify manifest and patched WAV header were persisted into vault storage
    expect(take!.manifestPath).not.toBeNull();
    const storedManifest = await vault.readText(take!.manifestPath!);
    expect(storedManifest).toBe(take!.manifestJson);
    const parsedManifest = JSON.parse(take!.manifestJson) as { stems: unknown[]; durationMs: number };
    expect(parsedManifest.durationMs).toBe(6000);
    expect(parsedManifest.stems).toHaveLength(4);

    const wavBlob = await vault.readBlob(take!.stems[3].opfsPath!, "audio/wav");
    expect(wavBlob).not.toBeNull();
    expect(wavBlob!.size).toBe(300);
    const wavView = new DataView(await wavBlob!.arrayBuffer());
    // Header at offset 0 was patched with final dataByteLength = 128 frames * 2 bytes = 256
    expect(wavView.getUint32(40, true)).toBe(256);
    expect(wavView.getUint8(44)).toBe(7);
  });

  it("rejects starting when no armed sources exist", async () => {
    const { factory } = createFakeFactory();
    const controller = createParallelRecorder({ factory });
    await expect(controller.start([makeMic("m1", "Muted", false)], { timesliceMs: 500 })).rejects.toThrow(/No armed sources/);
  });
});
