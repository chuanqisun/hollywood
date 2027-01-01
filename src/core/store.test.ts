import { BehaviorSubject, firstValueFrom } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { MAX_NOTIFICATION_HISTORY, createRecorderStore, pickNextUnopenedDeviceId } from "./store";
import { IDENTITY_TRANSFORM } from "./transform";
import type {
  AudioSourceState,
  CameraSourceState,
  CapturedPhoto,
  DeviceOption,
  EnvironmentCapabilities,
  RecordedTake,
  SourceEntry,
  SourceState,
} from "./types";

const MOCK_CAPS: EnvironmentCapabilities = {
  getUserMedia: true,
  getDisplayMedia: true,
  imageCapture: true,
  captureController: true,
  audioWorklet: true,
  setSinkId: true,
  selectAudioOutput: false,
  showDirectoryPicker: true,
  videoMimeTypes: ["video/webm;codecs=vp9,opus", "video/webm"],
  audioMimeTypes: ["audio/webm;codecs=opus"],
  supportedConstraints: {},
};

function makeFakeStream(): MediaStream {
  return {
    getAudioTracks: () => [],
    getVideoTracks: () => [],
    getTracks: () => [],
  } as unknown as MediaStream;
}

function makeCameraEntry(id: string, armed = true, deviceId = `dev-${id}`): SourceEntry {
  const state: CameraSourceState = {
    id,
    kind: "camera",
    label: `Camera ${id}`,
    armed,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    deviceId,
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
  };
  return { id, kind: "camera", state$: new BehaviorSubject<SourceState>(state), stream$: new BehaviorSubject(makeFakeStream()) };
}

function makeMicEntry(id: string, armed = true, deviceId = `mic-${id}`): SourceEntry {
  const state: AudioSourceState = {
    id,
    kind: "mic",
    label: `Mic ${id}`,
    armed,
    ended: false,
    recordingBytes: 0,
    error: null,
    rawCapabilities: null,
    rawSettings: null,
    deviceId,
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
  };
  return { id, kind: "mic", state$: new BehaviorSubject<SourceState>(state), stream$: new BehaviorSubject(makeFakeStream()) };
}

describe("createRecorderStore", () => {
  it("implements single-open accordion by default and multi-open with override or setting", () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });
    store.addSource(makeCameraEntry("a"));
    store.addSource(makeMicEntry("b"));
    store.addSource(makeCameraEntry("c"));

    expect(store.expandedIds$.value).toEqual([]);

    store.toggleExpand("a");
    expect(store.expandedIds$.value).toEqual(["a"]);

    store.toggleExpand("b");
    expect(store.expandedIds$.value).toEqual(["b"]);

    store.toggleExpand("c", true);
    expect(store.expandedIds$.value).toEqual(["b", "c"]);

    store.toggleExpand("b");
    expect(store.expandedIds$.value).toEqual(["c"]);

    store.setAllowMultipleExpanded(true);
    store.toggleExpand("a");
    expect(store.expandedIds$.value).toEqual(["c", "a"]);

    store.setAllowMultipleExpanded(false);
    expect(store.expandedIds$.value).toEqual(["a"]);

    store.collapseAll();
    expect(store.expandedIds$.value).toEqual([]);
  });

  it("removes expanded state when an expanded source is removed and reorders cleanly", () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });
    store.addSource(makeCameraEntry("a"), { expand: true });
    store.addSource(makeMicEntry("b"));
    store.addSource(makeCameraEntry("c"));

    expect(store.expandedIds$.value).toEqual(["a"]);

    store.moveSource("c", -1);
    expect(store.sources$.value.map((s) => s.id)).toEqual(["a", "c", "b"]);

    store.moveSource("a", -1);
    expect(store.sources$.value.map((s) => s.id)).toEqual(["a", "c", "b"]);

    const removed = store.removeSource("a");
    expect(removed?.id).toBe("a");
    expect(store.expandedIds$.value).toEqual([]);
    expect(store.sources$.value.map((s) => s.id)).toEqual(["c", "b"]);
  });

  it("tracks armedCount$, cameraCount$, and isRecordingOrPaused$ reactively", async () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });
    store.addSource(makeCameraEntry("cam1", true));
    store.addSource(makeMicEntry("mic1", false));

    expect(await firstValueFrom(store.armedCount$)).toBe(1);
    expect(await firstValueFrom(store.cameraCount$)).toBe(1);
    expect(await firstValueFrom(store.isRecordingOrPaused$)).toBe(false);

    store.setTransport({ status: "recording" });
    expect(await firstValueFrom(store.isRecordingOrPaused$)).toBe(true);

    store.setTransport({ status: "paused" });
    expect(await firstValueFrom(store.isRecordingOrPaused$)).toBe(true);

    store.setTransport({ status: "idle" });
    expect(await firstValueFrom(store.isRecordingOrPaused$)).toBe(false);

    store.updateSourceState("mic1", (s) => ({ ...s, armed: true }));
    expect(await firstValueFrom(store.armedCount$)).toBe(2);

    store.updateSourceState("cam1", (s) => ({ ...s, ended: true }));
    expect(await firstValueFrom(store.armedCount$)).toBe(1);
    expect(await firstValueFrom(store.cameraCount$)).toBe(0);
  });

  it("picks the next unopened camera or mic device automatically", () => {
    const devices: DeviceOption[] = [
      { deviceId: "cam-1", groupId: "g1", kind: "videoinput", label: "Brio" },
      { deviceId: "cam-2", groupId: "g2", kind: "videoinput", label: "Integrated" },
    ];
    const openCam1 = makeCameraEntry("a", true, "cam-1");
    const openCam2 = makeCameraEntry("b", true, "cam-2");

    expect(pickNextUnopenedDeviceId(devices, [], "camera")).toBe("cam-1");
    expect(pickNextUnopenedDeviceId(devices, [openCam1], "camera")).toBe("cam-2");
    expect(pickNextUnopenedDeviceId(devices, [openCam1, openCam2], "camera")).toBeUndefined();
  });

  it("unifies takes and photos newest-first, supports stem deletion, clearAll, and revokes any object URLs", () => {
    const revokeObjectUrl = vi.fn();
    const store = createRecorderStore({ capabilities: MOCK_CAPS, revokeObjectUrl });

    const take: RecordedTake = {
      sessionId: "20270101-120000",
      startedAtIso: "2027-01-01T12:00:00.000Z",
      endedAtIso: "2027-01-01T12:00:10.000Z",
      durationMs: 10_000,
      outputFolderName: "OPFS",
      manifestPath: "takes/20270101-120000/20270101-120000_session-manifest.json",
      manifestJson: "{}",
      stems: [
        {
          id: "s1",
          sessionId: "20270101-120000",
          sourceId: "cam1",
          sourceKind: "camera",
          sourceLabel: "Cam 1",
          trackKind: "video",
          filename: "cam1.webm",
          mimeType: "video/webm",
          sizeBytes: 1000,
          durationMs: 10_000,
          savedToDisk: true,
          opfsPath: "takes/20270101-120000/cam1.webm",
          objectUrl: "blob:stem-1",
        },
        {
          id: "s2",
          sessionId: "20270101-120000",
          sourceId: "mic1",
          sourceKind: "mic",
          sourceLabel: "Mic 1",
          trackKind: "audio",
          filename: "mic1.wav",
          mimeType: "audio/wav",
          sizeBytes: 500,
          durationMs: 10_000,
          savedToDisk: true,
          opfsPath: "takes/20270101-120000/mic1.wav",
          objectUrl: null,
        },
      ],
    };

    const photo: CapturedPhoto = {
      id: "p1",
      sourceId: "cam1",
      sourceLabel: "Cam 1",
      filename: "p1.png",
      mimeType: "image/png",
      width: 1920,
      height: 1080,
      sizeBytes: 2048,
      engineUsed: "takePhoto",
      transform: IDENTITY_TRANSFORM,
      transformApplied: true,
      capturedAtIso: "2027-01-01T12:05:00.000Z",
      opfsPath: "photos/p1.png",
      thumbnailDataUrl: "data:image/jpeg;base64,abc",
      objectUrl: "blob:photo-1",
      blob: null,
      settingsSnapshot: null,
    };

    store.addTake(take);
    store.addPhoto(photo);

    // Unified single thread sorted latest-first (photo at 12:05 ahead of take at 12:00:10)
    expect(store.outputs$.value.map((x) => x.id)).toEqual(["p1", "20270101-120000"]);

    // In-place background photo finalization updates sizeBytes without reordering or replacing unrelated entries
    store.updatePhoto("p1", (p) => ({ ...p, sizeBytes: 4096 }));
    const updatedPhoto = store.outputs$.value[0];
    expect(updatedPhoto.kind === "photo" && updatedPhoto.photo.sizeBytes).toBe(4096);

    // Deleting a single stem removes it and revokes its URL while keeping the remaining stem
    const stemRes = store.removeStemFromTake("20270101-120000", "s1");
    expect(stemRes.takeRemoved).toBe(false);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:stem-1");
    const updatedTake = store.outputs$.value.find((x) => x.id === "20270101-120000");
    expect(updatedTake?.kind === "take" && updatedTake.take.stems.map((s) => s.id)).toEqual(["s2"]);

    // Clear all removes both videos/audio takes and photos in one action
    store.clearOutputs();
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:photo-1");
    expect(store.outputs$.value).toHaveLength(0);
  });

  it("retains newest-first notification history with latestNotification$, cap, and clear", async () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });
    expect(await firstValueFrom(store.latestNotification$)).toBeNull();

    store.pushNotification({ kind: "info", text: "Added camera" }, 1000);
    store.pushNotification({ kind: "error", text: "Mic failed" }, 2000);

    expect(store.notifications$.value.map((n) => n.text)).toEqual(["Mic failed", "Added camera"]);
    expect((await firstValueFrom(store.latestNotification$))?.text).toBe("Mic failed");

    for (let i = 0; i < MAX_NOTIFICATION_HISTORY + 10; i += 1) {
      store.pushNotification({ kind: "info", text: `msg-${i}` }, 3000 + i);
    }
    expect(store.notifications$.value).toHaveLength(MAX_NOTIFICATION_HISTORY);
    expect(store.notifications$.value[0].text).toBe(`msg-${MAX_NOTIFICATION_HISTORY + 9}`);

    store.clearNotifications();
    expect(store.notifications$.value).toEqual([]);
    expect(await firstValueFrom(store.latestNotification$)).toBeNull();

    // Global display audio pre-pick preferences
    expect(store.displayAudioPrefs$.value).toEqual({
      restrictOwnAudio: true,
      suppressLocalAudioPlayback: false,
    });
    store.setDisplayAudioPrefs({ suppressLocalAudioPlayback: true });
    expect(store.displayAudioPrefs$.value).toEqual({
      restrictOwnAudio: true,
      suppressLocalAudioPlayback: true,
    });
    store.setDisplayAudioPrefs({ restrictOwnAudio: false });
    expect(store.displayAudioPrefs$.value).toEqual({
      restrictOwnAudio: false,
      suppressLocalAudioPlayback: true,
    });
  });
});
