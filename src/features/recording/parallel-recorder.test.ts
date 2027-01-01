import { BehaviorSubject } from "rxjs";
import { describe, expect, it } from "vitest";
import { createMemoryVaultStorage } from "../outputs/output-feed";
import { buildWavHeader } from "../sources/audio/wav-encoder";
import { IDENTITY_TRANSFORM } from "../sources/shared/transform";
import type { AudioSourceHandle, AudioSourceState, CameraSourceHandle, CameraSourceState, ScreenSourceHandle, ScreenSourceState } from "../sources/types";
import { buildPhotoFilename, buildSessionManifest, buildStemFilename, sanitizeFilenamePart } from "./manifest";
import {
  createParallelRecorder,
  planParallelStemJobs,
  type PlannedStemJob,
  type StemRecorderCallbacks,
  type StemRecorderFactory,
  type StemRecorderInstance,
} from "./parallel-recorder";

function makeFakeStream(options?: { audioTracks?: number; videoTracks?: number }): MediaStream {
  const audioTracks = Array.from({ length: options?.audioTracks ?? 0 }, (_, i) => ({ id: `a${i}` }));
  const videoTracks = Array.from({ length: options?.videoTracks ?? 0 }, (_, i) => ({ id: `v${i}` }));
  return {
    getAudioTracks: () => audioTracks,
    getVideoTracks: () => videoTracks,
    getTracks: () => [...videoTracks, ...audioTracks],
  } as unknown as MediaStream;
}

function makeCameraHandle(id: string, label: string, overrides?: Partial<CameraSourceState>): CameraSourceHandle {
  const state: CameraSourceState = {
    id,
    kind: "camera",
    label,
    hardwareLabel: label,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    hasCustomPrefs: false,
    deviceId: id,
    requestPtz: false,
    width: 1920,
    height: 1080,
    frameRate: 60,
    pausePreviewOnRec: false,
    videoMimeType: "video/webm;codecs=vp9,opus",
    videoBitsPerSecond: 12_000_000,
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    controls: {},
    photoCapabilities: null,
    photoSettings: {},
    photoFormat: "image/jpeg",
    photoApplyTransform: true,
    photoEngine: "auto",
    ...overrides,
  };
  return {
    id,
    kind: "camera",
    state$: new BehaviorSubject(state),
    stream$: new BehaviorSubject(makeFakeStream({ videoTracks: 1 })),
    telemetry$: new BehaviorSubject({ width: state.width, height: state.height, droppedFrames: 0 }),
  } as unknown as CameraSourceHandle;
}

function makeScreenHandle(id: string, label: string, overrides?: Partial<ScreenSourceState>): ScreenSourceHandle {
  const state: ScreenSourceState = {
    id,
    kind: "screen",
    label,
    hardwareLabel: label,
    armed: true,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    hasCustomPrefs: false,
    displaySurface: "window",
    width: 2560,
    height: 1440,
    frameRate: 60,
    pausePreviewOnRec: false,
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
    state$: new BehaviorSubject(state),
    stream$: new BehaviorSubject(makeFakeStream({ videoTracks: 1 })),
    telemetry$: new BehaviorSubject({ width: state.width, height: state.height, droppedFrames: 0 }),
    controller: null,
  } as unknown as ScreenSourceHandle;
}

function makeAudioHandle(id: string, label: string, armed = true, overrides?: Partial<AudioSourceState>): AudioSourceHandle {
  const state: AudioSourceState = {
    id,
    kind: "mic",
    label,
    hardwareLabel: label,
    armed,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    hasCustomPrefs: false,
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
    dsp: { echoCancellation: "true", noiseSuppression: true, autoGainControl: true, voiceIsolation: false, channelCount: "auto", sampleRate: "auto" },
    ...overrides,
  };
  return {
    id,
    kind: state.kind,
    state$: new BehaviorSubject(state),
    stream$: new BehaviorSubject(makeFakeStream({ audioTracks: 1 })),
    meter$: new BehaviorSubject({ rmsDb: -96, peakDb: -96, clipCount: 0 }),
  } as unknown as AudioSourceHandle;
}

describe("parallel recording, manifest, and filenames", () => {
  it("sanitizes filenames safely and deduplicates colliding stem names in a parallel plan", () => {
    expect(sanitizeFilenamePart("../../../etc/passwd")).toBe("etc-passwd");
    expect(buildStemFilename("s1", "Desk Mic", "audio", "audio/wav")).toBe("s1_desk-mic.wav");
    expect(buildPhotoFilename("Face Cam", "image/jpeg", new Date(2027, 0, 1, 12, 0, 0))).toBe("20270101-120000_face-cam.jpg");

    const cam1 = makeCameraHandle("c1", "Face Cam", {
      videoMimeType: "video/webm;codecs=vp9,opus",
      videoBitsPerSecond: 20_000_000,
      transform: { flipH: true, flipV: false, rotation: 90 },
    });
    const cam2 = makeCameraHandle("c2", "Face Cam", { videoMimeType: "video/webm;codecs=vp9,opus" });
    const disarmed = makeAudioHandle("m1", "Muted", false);
    const mic = makeAudioHandle("m2", "Desk Mic", true, { audioEngine: "wav-32f" });

    const jobs = planParallelStemJobs([cam1, cam2, disarmed, mic], "sess", () => true);
    expect(jobs).toHaveLength(3);
    expect(new Set(jobs.map((j) => j.filename)).size).toBe(3);
    expect(jobs[0].ffmpegFilter).toBe("hflip,transpose=1");
    expect(jobs[2].engine).toBe("wav-32f");
  });

  it("records parallel stems to vault, excludes paused duration, patches WAV headers, and writes manifest", async () => {
    let clock = 1_700_000_000_000;
    const instances: { job: PlannedStemJob; state: string; stopped: boolean }[] = [];

    const factory: StemRecorderFactory = {
      async create(_source, job, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance> {
        const rec = { job, state: "created", stopped: false };
        instances.push(rec);
        return {
          start() {
            rec.state = "recording";
            if (job.engine === "media-recorder") {
              callbacks.onChunk(new Blob([new Uint8Array(128)], { type: job.mimeType }));
            } else {
              callbacks.onChunk(buildWavHeader(0, 1, 48000, 16));
              callbacks.onChunk(new Uint8Array(256).fill(7));
              callbacks.onProgressBytes(300);
            }
          },
          pause() {
            rec.state = "paused";
          },
          resume() {
            rec.state = "recording";
          },
          async stop() {
            rec.state = "stopped";
            rec.stopped = true;
            if (job.engine !== "media-recorder") {
              return {
                blob: null,
                headerPatch: buildWavHeader(128, 1, 48000, 16),
                sizeBytes: 300,
                mimeType: "audio/wav",
                sampleRate: 48000,
                channelCount: 1,
                waveformPeaks: [0.2, 0.8],
              };
            }
            return { blob: null, sizeBytes: 128, mimeType: job.mimeType, thumbnailDataUrl: "data:image/jpeg;base64,thumb" };
          },
        };
      },
    };

    const vault = createMemoryVaultStorage();
    const controller = createParallelRecorder({ factory, now: () => clock, isMimeSupported: () => true });

    const cam = makeCameraHandle("c1", "Cam A");
    const screen = makeScreenHandle("s1", "Browser");
    const mic = makeAudioHandle("m1", "Mic 1");

    const started = await controller.start([cam, screen, mic], { timesliceMs: 500, vault });
    expect(started.stemCount).toBe(3);

    clock += 3000;
    controller.pause();
    clock += 2000; // paused duration excluded
    controller.resume();
    clock += 1000;

    await controller.finishSourceEarly("s1");
    expect(instances.find((i) => i.job.sourceId === "s1")?.stopped).toBe(true);
    expect(instances.find((i) => i.job.sourceId === "c1")?.stopped).toBe(false);

    clock += 2000;
    const take = await controller.stop();
    expect(take).not.toBeNull();
    expect(take!.durationMs).toBe(6000);
    expect(take!.stems).toHaveLength(3);

    // Manifest persisted and valid
    const storedManifest = await vault.readText(take!.manifestPath!);
    expect(storedManifest).toBe(take!.manifestJson);
    const rebuilt = buildSessionManifest({
      sessionId: take!.sessionId,
      startedAtIso: take!.startedAtIso,
      endedAtIso: take!.endedAtIso,
      durationMs: take!.durationMs,
      stems: take!.stems,
    });
    expect(rebuilt.stems).toHaveLength(3);

    // WAV header at offset 0 was patched with final PCM payload length (256 bytes)
    const wavBlob = await vault.readBlob(take!.stems[2].opfsPath!, "audio/wav");
    expect(new DataView(await wavBlob!.arrayBuffer()).getUint32(40, true)).toBe(256);

    // Rejects starting when no armed sources exist
    await expect(controller.start([makeAudioHandle("m2", "Off", false)], { timesliceMs: 500 })).rejects.toThrow();
  });
});
