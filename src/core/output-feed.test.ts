import { describe, expect, it } from "vitest";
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
} from "./output-feed";
import { IDENTITY_TRANSFORM } from "./transform";
import type { CapturedPhoto, DirectoryHandleLike, DirectoryWritableLike, RecordedTake } from "./types";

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
              if (chunk instanceof Uint8Array) {
                chunks.push(chunk);
              } else if (chunk instanceof Blob) {
                chunks.push(new Uint8Array(await chunk.arrayBuffer()));
              } else if (typeof chunk === "string") {
                chunks.push(new TextEncoder().encode(chunk));
              }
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

describe("output-feed & OPFS vault", () => {
  const sampleTake: RecordedTake = {
    sessionId: "20270101-130000",
    startedAtIso: "2027-01-01T13:00:00.000Z",
    endedAtIso: "2027-01-01T13:00:12.000Z",
    durationMs: 12_000,
    outputFolderName: "OPFS",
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
        savedToDisk: true,
        opfsPath: "takes/20270101-130000/20270101-130000_logitech-brio.webm",
        objectUrl: null,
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
        savedToDisk: true,
        opfsPath: "takes/20270101-130000/20270101-130000_desk-mic.wav",
        objectUrl: null,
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
    engineUsed: "takePhoto",
    transform: IDENTITY_TRANSFORM,
    transformApplied: false,
    capturedAtIso: "2027-01-01T13:01:00.000Z",
    opfsPath: "photos/20270101-130100_logitech-brio.png",
    thumbnailDataUrl: "data:image/jpeg;base64,photoThumb",
    objectUrl: null,
    blob: null,
    settingsSnapshot: null,
  };

  it("sorts mixed takes and photos newest-first, persists vault index, and hydrates cleanly", async () => {
    const vault = createMemoryVaultStorage();
    const takeItem = createTakeFeedItem(sampleTake);
    const photoItem = createPhotoFeedItem(samplePhoto);

    const sorted = sortOutputFeedNewestFirst([takeItem, photoItem]);
    expect(sorted.map((x) => x.id)).toEqual(["photo-1", "20270101-130000"]);
    expect(countOutputMediaFiles(sorted)).toEqual({
      totalFiles: 3,
      totalBytes: 7500,
      takeCount: 1,
      photoCount: 1,
    });

    await saveVaultIndex(vault, sorted);
    const hydrated = await loadVaultIndex(vault);
    expect(hydrated).toHaveLength(2);
    expect(hydrated[0].kind).toBe("photo");
    expect(hydrated[1].kind).toBe("take");
    if (hydrated[1].kind === "take") {
      expect(hydrated[1].take.stems[0].thumbnailDataUrl).toBe("data:image/jpeg;base64,videoThumb");
      expect(hydrated[1].take.stems[1].waveformPeaks).toEqual([0.1, 0.7, 0.4, 0.9]);
    }
  });

  it("streams batch export from OPFS vault into session subfolders + root photos via File System Access API", async () => {
    const vault = createMemoryVaultStorage();
    await vault.writeFile(sampleTake.stems[0].opfsPath!, new Uint8Array([1, 2, 3, 4]));
    await vault.writeFile(sampleTake.stems[1].opfsPath!, new Uint8Array([5, 6, 7]));
    await vault.writeFile(sampleTake.manifestPath!, sampleTake.manifestJson);
    await vault.writeFile(samplePhoto.opfsPath!, new Uint8Array([9, 8, 7, 6, 5]));

    const items = sortOutputFeedNewestFirst([createTakeFeedItem(sampleTake), createPhotoFeedItem(samplePhoto)]);
    const plan = buildBatchExportPlan(items);
    expect(plan).toHaveLength(4);

    const dest = makeFakeDirectoryTree("exports");
    const progressUpdates: number[] = [];
    const result = await exportOutputsToDirectory(items, vault, dest.handle, (p) => progressUpdates.push(p.completedFiles));

    expect(result).toEqual({ exportedFiles: 4, skippedFiles: 0 });
    expect(progressUpdates[progressUpdates.length - 1]).toBe(4);
    expect(Array.from(dest.files.get("20270101-130100_logitech-brio.png") ?? [])).toEqual([9, 8, 7, 6, 5]);
    expect(Array.from(dest.files.get("20270101-130000/20270101-130000_logitech-brio.webm") ?? [])).toEqual([1, 2, 3, 4]);
    expect(Array.from(dest.files.get("20270101-130000/20270101-130000_desk-mic.wav") ?? [])).toEqual([5, 6, 7]);
    expect(new TextDecoder().decode(dest.files.get("20270101-130000/20270101-130000_session-manifest.json"))).toBe(sampleTake.manifestJson);
  });

  it("supports positioned offset writes (WAV header patching), recursive deletePath, and clearAll on vault storage", async () => {
    const vault = createMemoryVaultStorage();
    const w = await vault.openWritable("takes/s1/audio.wav");
    await w.write(new Uint8Array([0, 0, 0, 0]));
    await w.write(new Uint8Array([10, 20, 30]));
    await w.write({ type: "write", position: 0, data: new Uint8Array([82, 73, 70, 70]) });
    await w.close();

    const blob = await vault.readBlob("takes/s1/audio.wav", "audio/wav");
    expect(blob?.type).toBe("audio/wav");
    expect(Array.from(new Uint8Array(await blob!.arrayBuffer()))).toEqual([82, 73, 70, 70, 10, 20, 30]);

    await vault.deletePath("takes/s1");
    expect(await vault.readBlob("takes/s1/audio.wav")).toBeNull();

    await vault.writeFile("photos/a.png", new Uint8Array([1, 2]));
    await vault.clearAll();
    expect(await vault.readBlob("photos/a.png")).toBeNull();
  });
});
