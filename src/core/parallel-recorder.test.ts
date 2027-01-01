import { BehaviorSubject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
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
import type { AudioSourceState, CameraSourceState, DirectoryHandleLike, ScreenSourceState, SourceEntry, SourceState } from "./types";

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

function makeScreen(id: string, label: string, overrides?: Partial<ScreenSourceState>, audioTracks = 1): SourceEntry {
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
    hasAudioTrack: audioTracks > 0,
    audioMode: "split",
    audioEngine: "wav-16",
    audioMimeType: "audio/webm;codecs=opus",
    audioBitsPerSecond: 192_000,
    contentHint: "text",
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    zoomLevel: null,
    canControlZoom: false,
    ...overrides,
  };
  return {
    id,
    kind: "screen",
    state$: new BehaviorSubject<SourceState>(state),
    stream$: new BehaviorSubject(makeFakeStream({ videoTracks: 1, audioTracks })),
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
    const screenSplit = makeScreen("s1", "IDE Window", { audioMode: "split", audioEngine: "wav-32f" }, 1);
    const micDisarmed = makeMic("m1", "Disarmed Mic", false);
    const micOpus = makeMic("m2", "Desk Mic", true, {
      audioEngine: "media-recorder",
      audioMimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 256_000,
    });

    const jobs = planParallelStemJobs([cam1, cam2, screenSplit, micDisarmed, micOpus], "20270101-120000", () => true);

    expect(jobs).toHaveLength(5);
    expect(jobs.map((j) => j.filename)).toEqual([
      "20270101-120000_face-cam.webm",
      "20270101-120000_face-cam.mp4",
      "20270101-120000_ide-window-video.webm",
      "20270101-120000_ide-window-audio.wav",
      "20270101-120000_desk-mic.webm",
    ]);

    expect(jobs[0].bitsPerSecond).toBe(20_000_000);
    expect(jobs[0].ffmpegFilter).toBe("hflip,transpose=1");
    expect(jobs[1].bitsPerSecond).toBe(8_000_000);
    expect(jobs[1].mimeType).toBe("video/mp4;codecs=avc1.640028");
    expect(jobs[3].engine).toBe("wav-32f");
    expect(jobs[4].engine).toBe("media-recorder");
    expect(jobs[4].bitsPerSecond).toBe(256_000);
  });

  it("plans muxed or video-only screen stems according to audioMode", () => {
    const muxed = makeScreen("s1", "Tab", { audioMode: "muxed" }, 1);
    const videoOnly = makeScreen("s2", "Monitor", { audioMode: "video-only" }, 1);

    const jobs = planParallelStemJobs([muxed, videoOnly], "sess", () => true);
    expect(jobs).toHaveLength(2);
    expect(jobs[0].trackKind).toBe("muxed");
    expect(jobs[0].mimeType).toBe("video/webm;codecs=vp9,opus");
    expect(jobs[1].trackKind).toBe("video");
    expect(jobs[1].mimeType).toBe("video/webm;codecs=vp9");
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
              callbacks.onProgressBytes(256);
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
              const wavBlob = new Blob([new Uint8Array(512)], { type: "audio/wav" });
              return { blob: wavBlob, sizeBytes: 512, mimeType: "audio/wav", sampleRate: 48000, channelCount: 1 };
            }
            return { blob: null, sizeBytes: 128, mimeType: job.mimeType };
          },
        };
      },
    };

    return { factory, instances };
  }

  it("records parallel stems with pause/resume elapsed time and handles single-source early stop", async () => {
    let clock = 1_700_000_000_000;
    const { factory, instances } = createFakeFactory();
    const progressCalls: number[] = [];

    const controller = createParallelRecorder({
      factory,
      now: () => clock,
      createObjectUrl: (b) => `blob:${b.size}`,
      isMimeSupported: () => true,
      onProgress: (p) => progressCalls.push(p.totalBytes),
    });

    const cam = makeCamera("c1", "Cam A");
    const screen = makeScreen("s1", "Browser", { audioMode: "split" }, 1);
    const mic = makeMic("m1", "Mic 1");

    const started = await controller.start([cam, screen, mic], { timesliceMs: 500, folder: null });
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
    expect(take!.stems.every((s) => s.objectUrl !== null)).toBe(true);
    expect(progressCalls.length).toBeGreaterThan(0);

    const parsedManifest = JSON.parse(take!.manifestJson) as { stems: unknown[]; durationMs: number };
    expect(parsedManifest.durationMs).toBe(6000);
    expect(parsedManifest.stems).toHaveLength(4);
  });

  it("streams chunks and WAV output directly to a chosen DirectoryHandle and writes session-manifest.json", async () => {
    const writtenFiles = new Map<string, { chunks: unknown[]; closed: boolean }>();
    const fakeFolder: DirectoryHandleLike = {
      name: "demo-takes",
      async getFileHandle(name) {
        const entry = { chunks: [] as unknown[], closed: false };
        writtenFiles.set(name, entry);
        return {
          async createWritable() {
            return {
              async write(data) {
                entry.chunks.push(data);
              },
              async close() {
                entry.closed = true;
              },
            };
          },
        };
      },
    };

    const { factory } = createFakeFactory();
    const controller = createParallelRecorder({
      factory,
      now: () => 1_700_000_000_000,
      createObjectUrl: vi.fn(() => "blob:url"),
      isMimeSupported: () => true,
    });

    await controller.start([makeCamera("c1", "Cam"), makeMic("m1", "Mic")], { timesliceMs: 500, folder: fakeFolder });
    const take = await controller.stop();

    expect(take?.outputFolderName).toBe("demo-takes");
    expect(take?.stems.every((s) => s.savedToDisk)).toBe(true);
    expect(writtenFiles.size).toBe(3);
    for (const file of writtenFiles.values()) {
      expect(file.closed).toBe(true);
      expect(file.chunks.length).toBeGreaterThan(0);
    }
  });

  it("rejects starting when no armed sources exist", async () => {
    const { factory } = createFakeFactory();
    const controller = createParallelRecorder({ factory });
    await expect(controller.start([makeMic("m1", "Muted", false)], { timesliceMs: 500, folder: null })).rejects.toThrow(/No armed sources/);
  });
});
