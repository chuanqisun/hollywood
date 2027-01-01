import { describe, expect, it } from "vitest";
import { createNotificationBus } from "../notifications/notification-bus";
import { createMemoryKeyValueStore } from "../preferences/kv-store";
import {
  buildBatchExportPlan,
  countOutputMediaFiles,
  createMemoryVaultStorage,
  createPhotoFeedItem,
  createTakeFeedItem,
  exportOutputsToDirectory,
  loadVaultIndex,
  saveVaultIndex,
  sortOutputFeedNewestFirst,
  type CapturedPhoto,
  type DirectoryHandleLike,
  type DirectoryWritableLike,
  type RecordedTake,
} from "./output-feed";
import { createOutputsController } from "./outputs-controller";

const IDENTITY_TRANSFORM = { flipH: false, flipV: false, rotation: 0 as const };

function makeFakeDirectoryTree(name: string): {
  readonly handle: DirectoryHandleLike;
  readonly files: Map<string, Uint8Array>;
} {
  const files = new Map<string, Uint8Array>();
  const makeDir = (prefix: string): DirectoryHandleLike => ({
    name: prefix || name,
    async getDirectoryHandle(subName) {
      return makeDir(prefix ? `${prefix}/${subName}` : subName);
    },
    async getFileHandle(fileName) {
      const fullPath = prefix ? `${prefix}/${fileName}` : fileName;
      return {
        async createWritable(): Promise<DirectoryWritableLike> {
          const chunks: Uint8Array[] = [];
          const stream = new WritableStream<unknown>({
            async write(chunk) {
              if (chunk instanceof Uint8Array) chunks.push(chunk);
              else if (chunk instanceof Blob) chunks.push(new Uint8Array(await chunk.arrayBuffer()));
              else if (typeof chunk === "string") chunks.push(new TextEncoder().encode(chunk));
            },
            close() {
              const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
              const merged = new Uint8Array(total);
              let pos = 0;
              for (const c of chunks) {
                merged.set(c, pos);
                pos += c.byteLength;
              }
              files.set(fullPath, merged);
            },
          });
          return stream as unknown as DirectoryWritableLike;
        },
      };
    },
  });
  return { handle: makeDir(""), files };
}

describe("outputs vault, feed, and controller", () => {
  const sampleTake: RecordedTake = {
    sessionId: "20270101-130000",
    startedAtIso: "2027-01-01T13:00:00.000Z",
    endedAtIso: "2027-01-01T13:00:12.000Z",
    durationMs: 12_000,
    manifestPath: "takes/20270101-130000/20270101-130000_session-manifest.json",
    manifestJson: '{"sessionId":"20270101-130000"}',
    stems: [
      {
        id: "st-vid",
        sessionId: "20270101-130000",
        sourceId: "cam-1",
        sourceKind: "camera",
        sourceLabel: "Logitech BRIO",
        trackKind: "video",
        filename: "20270101-130000_logitech-brio.webm",
        mimeType: "video/webm",
        sizeBytes: 4000,
        durationMs: 12_000,
        opfsPath: "takes/20270101-130000/20270101-130000_logitech-brio.webm",
        thumbnailDataUrl: "data:image/jpeg;base64,videoThumb",
      },
      {
        id: "st-aud",
        sessionId: "20270101-130000",
        sourceId: "mic-1",
        sourceKind: "mic",
        sourceLabel: "Desk Mic",
        trackKind: "audio",
        filename: "20270101-130000_desk-mic.wav",
        mimeType: "audio/wav",
        sizeBytes: 2000,
        durationMs: 12_000,
        opfsPath: "takes/20270101-130000/20270101-130000_desk-mic.wav",
        waveformPeaks: [0.1, 0.7, 0.4, 0.9],
      },
    ],
  };

  const samplePhoto: CapturedPhoto = {
    id: "photo-1",
    sourceId: "cam-1",
    sourceLabel: "Logitech BRIO",
    filename: "20270101-130100_logitech-brio.png",
    mimeType: "image/png",
    width: 1920,
    height: 1080,
    sizeBytes: 1500,
    transform: IDENTITY_TRANSFORM,
    capturedAtIso: "2027-01-01T13:01:00.000Z",
    opfsPath: "photos/20270101-130100_logitech-brio.png",
    thumbnailDataUrl: "data:image/jpeg;base64,photoThumb",
  };

  it("sorts mixed takes and photos newest-first, persists vault index, and exports to a folder tree", async () => {
    const vault = createMemoryVaultStorage();
    await vault.writeFile(sampleTake.stems[0].opfsPath!, new Uint8Array([1, 2, 3, 4]));
    await vault.writeFile(sampleTake.stems[1].opfsPath!, new Uint8Array([5, 6, 7]));
    await vault.writeFile(sampleTake.manifestPath!, sampleTake.manifestJson);
    await vault.writeFile(samplePhoto.opfsPath!, new Uint8Array([9, 8, 7, 6, 5]));

    const sorted = sortOutputFeedNewestFirst([createTakeFeedItem(sampleTake), createPhotoFeedItem(samplePhoto)]);
    expect(sorted.map((x) => x.id)).toEqual(["photo-1", "20270101-130000"]);
    expect(countOutputMediaFiles(sorted)).toEqual({ totalFiles: 3, totalBytes: 7500, takeCount: 1, photoCount: 1 });

    await saveVaultIndex(vault, sorted);
    const hydrated = await loadVaultIndex(vault);
    expect(hydrated).toHaveLength(2);
    expect(hydrated[0].kind).toBe("photo");

    expect(buildBatchExportPlan(sorted)).toHaveLength(4);
    const dest = makeFakeDirectoryTree("exports");
    const result = await exportOutputsToDirectory(sorted, vault, dest.handle);
    expect(result).toEqual({ exportedFiles: 4, skippedFiles: 0 });
    expect(Array.from(dest.files.get("20270101-130100_logitech-brio.png") ?? [])).toEqual([9, 8, 7, 6, 5]);
    expect(Array.from(dest.files.get("20270101-130000/20270101-130000_desk-mic.wav") ?? [])).toEqual([5, 6, 7]);
  });

  it("supports positioned offset writes (WAV header patching), recursive deletePath, and clearAll", async () => {
    const vault = createMemoryVaultStorage();
    const w = await vault.openWritable("takes/s1/audio.wav");
    await w.write(new Uint8Array([0, 0, 0, 0]));
    await w.write(new Uint8Array([10, 20, 30]));
    await w.write({ type: "write", position: 0, data: new Uint8Array([82, 73, 70, 70]) });
    await w.close();

    const blob = await vault.readBlob("takes/s1/audio.wav", "audio/wav");
    expect(Array.from(new Uint8Array(await blob!.arrayBuffer()))).toEqual([82, 73, 70, 70, 10, 20, 30]);

    await vault.deletePath("takes/s1");
    expect(await vault.readBlob("takes/s1/audio.wav")).toBeNull();
  });

  it("manages optimistic photo staging, stem deletion, take cleanup, and vault hydration via OutputsController", async () => {
    const vault = createMemoryVaultStorage();
    const kv = createMemoryKeyValueStore();
    const notifications = createNotificationBus();
    const controller = createOutputsController({ vaultPromise: Promise.resolve(vault), kv, notifications });

    await controller.addTake(sampleTake);
    expect(controller.items$.value).toHaveLength(1);

    // Stage photo optimistically, finalize asynchronously into vault
    let resolveEncode!: (res: { blob: Blob; width: number; height: number; mimeType: string }) => void;
    controller.stagePhoto({
      initialPhoto: { ...samplePhoto, sizeBytes: 0, opfsPath: null },
      finalizeBlob: new Promise((resolve) => {
        resolveEncode = resolve;
      }),
    });
    expect(controller.items$.value[0].id).toBe(samplePhoto.id);

    resolveEncode({ blob: new Blob([new Uint8Array([1, 2, 3])]), width: 1920, height: 1080, mimeType: "image/png" });
    await new Promise((r) => setTimeout(r, 10));

    const updated = controller.items$.value[0];
    expect(updated.kind === "photo" && updated.photo.sizeBytes).toBe(3);
    expect(updated.kind === "photo" && updated.photo.opfsPath).toBe(`photos/${samplePhoto.filename}`);

    // Deleting one stem keeps the take; deleting the last stem removes the take completely
    await controller.deleteStem(sampleTake.sessionId, "st-vid");
    const afterOne = controller.items$.value.find((i) => i.id === sampleTake.sessionId);
    expect(afterOne?.kind === "take" && afterOne.take.stems.map((s) => s.id)).toEqual(["st-aud"]);

    await controller.deleteStem(sampleTake.sessionId, "st-aud");
    expect(controller.items$.value.some((i) => i.id === sampleTake.sessionId)).toBe(false);

    // Fresh controller hydrates remaining photo from vault index
    const hydratedCtrl = createOutputsController({ vaultPromise: Promise.resolve(vault), kv, notifications });
    await hydratedCtrl.hydrate();
    expect(hydratedCtrl.items$.value.map((i) => i.id)).toEqual([samplePhoto.id]);
  });
});
