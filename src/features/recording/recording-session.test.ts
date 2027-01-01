import { BehaviorSubject, firstValueFrom } from "rxjs";
import { describe, expect, it } from "vitest";
import { createNotificationBus } from "../notifications/notification-bus";
import { createMemoryVaultStorage } from "../outputs/output-feed";
import { createOutputsController } from "../outputs/outputs-controller";
import { createMemoryKeyValueStore } from "../preferences/kv-store";
import { IDENTITY_TRANSFORM } from "../sources/shared/transform";
import type { CameraSourceHandle, CameraSourceState } from "../sources/types";
import type { PlannedStemJob, StemRecorderCallbacks, StemRecorderFactory, StemRecorderInstance } from "./parallel-recorder";
import { createRecordingSession } from "./recording-session";

function makeCameraSource(id: string, armed = true): CameraSourceHandle {
  const state$ = new BehaviorSubject<CameraSourceState>({
    id,
    kind: "camera",
    label: `Camera ${id}`,
    hardwareLabel: `Camera ${id}`,
    armed,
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
    frameRate: 30,
    pausePreviewOnRec: false,
    videoMimeType: "video/webm",
    videoBitsPerSecond: 12_000_000,
    transform: IDENTITY_TRANSFORM,
    transformMode: "raw",
    controls: {},
    photoCapabilities: null,
    photoSettings: {},
    photoFormat: "image/jpeg",
    photoApplyTransform: true,
    photoEngine: "auto",
  });

  const fakeStream = { getVideoTracks: () => [{ id: `v-${id}` }], getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream;
  return {
    id,
    kind: "camera",
    state$,
    stream$: new BehaviorSubject(fakeStream),
    telemetry$: new BehaviorSubject({ width: 1920, height: 1080, droppedFrames: 0 }),
    setRecordingBytes(bytes: number) {
      if (state$.value.recordingBytes !== bytes) state$.next({ ...state$.value, recordingBytes: bytes });
    },
  } as unknown as CameraSourceHandle;
}

function makeFakeFactory(): StemRecorderFactory {
  return {
    async create(_source, job: PlannedStemJob, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance> {
      return {
        start() {
          callbacks.onChunk(new Blob([new Uint8Array(64)], { type: job.mimeType }));
        },
        pause() {},
        resume() {},
        async stop() {
          return { blob: null, sizeBytes: 64, mimeType: job.mimeType, thumbnailDataUrl: null };
        },
      };
    },
  };
}

describe("recording-session lifecycle", () => {
  it("transitions idle -> recording -> paused -> recording -> idle, updates per-source bytes, and saves the take to outputs", async () => {
    const vault = createMemoryVaultStorage();
    const notifications = createNotificationBus();
    const outputs = createOutputsController({ vaultPromise: Promise.resolve(vault), kv: createMemoryKeyValueStore(), notifications });
    const cam1 = makeCameraSource("c1", true);
    const cam2 = makeCameraSource("c2", true);
    const sources = [cam1, cam2];

    const session = createRecordingSession({
      factory: makeFakeFactory(),
      outputs,
      notifications,
      getSources: () => sources,
      isMimeSupported: () => true,
    });

    expect(await firstValueFrom(session.isRecordingOrPaused$)).toBe(false);

    await session.toggleRecord(sources);
    expect(session.transport$.value.status).toBe("recording");
    expect(session.transport$.value.activeStemCount).toBe(2);
    expect(cam1.state$.value.recordingBytes).toBe(64);
    expect(await firstValueFrom(session.isRecordingOrPaused$)).toBe(true);

    session.togglePause();
    expect(session.transport$.value.status).toBe("paused");

    session.togglePause();
    expect(session.transport$.value.status).toBe("recording");

    await session.toggleRecord(sources);
    expect(session.transport$.value.status).toBe("idle");
    expect(cam1.state$.value.recordingBytes).toBe(0);
    expect(outputs.items$.value).toHaveLength(1);
    expect(outputs.items$.value[0].kind).toBe("take");
    if (outputs.items$.value[0].kind === "take") {
      expect(outputs.items$.value[0].take.stems).toHaveLength(2);
    }
  });

  it("reports an error and remains idle when starting with no armed sources", async () => {
    const notifications = createNotificationBus();
    const outputs = createOutputsController({
      vaultPromise: Promise.resolve(createMemoryVaultStorage()),
      kv: createMemoryKeyValueStore(),
      notifications,
    });
    const disarmed = makeCameraSource("c1", false);
    const session = createRecordingSession({
      factory: makeFakeFactory(),
      outputs,
      notifications,
      getSources: () => [disarmed],
    });

    await session.toggleRecord([disarmed]);
    expect(session.transport$.value.status).toBe("idle");
    expect(notifications.items$.value[0]?.kind).toBe("error");
  });
});
