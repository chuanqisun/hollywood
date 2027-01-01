import { BehaviorSubject, firstValueFrom } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { createRecorderStore } from "./store";
import { IDENTITY_TRANSFORM } from "./transform";
import type { AudioSourceState, CameraSourceState, CapturedPhoto, EnvironmentCapabilities, RecordedTake, SourceEntry, SourceState } from "./types";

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

function makeCameraEntry(id: string, armed = true): SourceEntry {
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
    deviceId: `dev-${id}`,
    width: 1920,
    height: 1080,
    frameRate: 60,
    droppedFrames: 0,
    formatPresetId: "1080p60",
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
  return { id, kind: "camera", state$: new BehaviorSubject<SourceState>(state), stream: makeFakeStream() };
}

function makeMicEntry(id: string, armed = true): SourceEntry {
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
    deviceId: `mic-${id}`,
    sampleRate: 48000,
    channelCount: 1,
    muted: false,
    gain: 1,
    recordProcessedGain: false,
    monitorEnabled: false,
    monitorSinkId: "",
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
  return { id, kind: "mic", state$: new BehaviorSubject<SourceState>(state), stream: makeFakeStream() };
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

    // Default single-accordion replaces previous expanded item
    store.toggleExpand("b");
    expect(store.expandedIds$.value).toEqual(["b"]);

    // Shift+click (multiOverride = true) opens alongside existing
    store.toggleExpand("c", true);
    expect(store.expandedIds$.value).toEqual(["b", "c"]);

    // Toggling an already expanded item collapses just that item
    store.toggleExpand("b");
    expect(store.expandedIds$.value).toEqual(["c"]);

    // Turning off allowMultiple collapses down to last expanded item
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

    // Boundary move is a no-op
    store.moveSource("a", -1);
    expect(store.sources$.value.map((s) => s.id)).toEqual(["a", "c", "b"]);

    const removed = store.removeSource("a");
    expect(removed?.id).toBe("a");
    expect(store.expandedIds$.value).toEqual([]);
    expect(store.sources$.value.map((s) => s.id)).toEqual(["c", "b"]);
  });

  it("tracks armedCount$ and cameraCount$ reactively when sources arm/disarm or end", async () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });
    store.addSource(makeCameraEntry("cam1", true));
    store.addSource(makeMicEntry("mic1", false));

    expect(await firstValueFrom(store.armedCount$)).toBe(1);
    expect(await firstValueFrom(store.cameraCount$)).toBe(1);

    store.updateSourceState("mic1", (s) => ({ ...s, armed: true }));
    expect(await firstValueFrom(store.armedCount$)).toBe(2);

    store.updateSourceState("cam1", (s) => ({ ...s, ended: true }));
    expect(await firstValueFrom(store.armedCount$)).toBe(1);
    expect(await firstValueFrom(store.cameraCount$)).toBe(0);
  });

  it("suspends preview only when recPreviewMode is 'off' AND recording/paused", async () => {
    const store = createRecorderStore({ capabilities: MOCK_CAPS });

    expect(await firstValueFrom(store.previewSuspended$)).toBe(false);

    store.setRecPreviewMode("off");
    expect(await firstValueFrom(store.previewSuspended$)).toBe(false);

    store.setTransport({ status: "recording" });
    expect(await firstValueFrom(store.previewSuspended$)).toBe(true);

    store.setTransport({ status: "paused" });
    expect(await firstValueFrom(store.previewSuspended$)).toBe(true);

    store.setRecPreviewMode("live");
    expect(await firstValueFrom(store.previewSuspended$)).toBe(false);

    store.setRecPreviewMode("off");
    store.setTransport({ status: "idle" });
    expect(await firstValueFrom(store.previewSuspended$)).toBe(false);
  });

  it("revokes object URLs when removing or clearing takes and photos", () => {
    const revokeObjectUrl = vi.fn();
    const store = createRecorderStore({ capabilities: MOCK_CAPS, revokeObjectUrl });

    const take: RecordedTake = {
      sessionId: "20270101-120000",
      startedAtIso: "2027-01-01T12:00:00.000Z",
      endedAtIso: "2027-01-01T12:00:10.000Z",
      durationMs: 10_000,
      outputFolderName: null,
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
          savedToDisk: false,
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
      capturedAtIso: "2027-01-01T12:00:00.000Z",
      objectUrl: "blob:photo-1",
      blob: new Blob(["img"], { type: "image/png" }),
      settingsSnapshot: null,
    };

    store.addTake(take);
    store.addPhoto(photo);

    store.removeTake("20270101-120000");
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:stem-1");
    expect(store.takes$.value).toHaveLength(0);

    store.removePhoto("p1");
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:photo-1");
    expect(store.photos$.value).toHaveLength(0);
  });
});
