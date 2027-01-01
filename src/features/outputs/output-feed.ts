import type { SourceKind, TransformRecordMode, VideoTransform } from "../../shared/media-types";

export const VAULT_INDEX_PATH = "index.json";

export interface RecordedStem {
  readonly id: string;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly sourceKind: SourceKind;
  readonly sourceLabel: string;
  readonly trackKind: "video" | "audio";
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly opfsPath: string | null;
  readonly thumbnailDataUrl?: string | null;
  readonly waveformPeaks?: readonly number[];
  readonly transform?: VideoTransform;
  readonly transformMode?: TransformRecordMode;
  readonly ffmpegFilter?: string | null;
  readonly width?: number;
  readonly height?: number;
  readonly sampleRate?: number;
  readonly channelCount?: number;
}

export interface RecordedTake {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationMs: number;
  readonly manifestPath: string | null;
  readonly stems: readonly RecordedStem[];
  readonly manifestJson: string;
}

export interface CapturedPhoto {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
  readonly transform: VideoTransform;
  readonly capturedAtIso: string;
  readonly opfsPath: string | null;
  readonly thumbnailDataUrl: string | null;
}

export interface StoredTakeOutput {
  readonly kind: "take";
  readonly id: string;
  readonly createdAtMs: number;
  readonly take: RecordedTake;
}

export interface StoredPhotoOutput {
  readonly kind: "photo";
  readonly id: string;
  readonly createdAtMs: number;
  readonly photo: CapturedPhoto;
}

export type OutputFeedItem = StoredTakeOutput | StoredPhotoOutput;

export type VaultWriteData =
  | Blob
  | ArrayBuffer
  | ArrayBufferView
  | string
  | {
      readonly type: "write";
      readonly position: number;
      readonly data: Blob | ArrayBuffer | ArrayBufferView | string;
    };

export interface VaultWritable {
  write(data: VaultWriteData): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface StorageUsageEstimate {
  readonly usageBytes: number;
  readonly quotaBytes: number;
  readonly persisted: boolean;
}

export interface VaultStorage {
  readonly kind: "opfs" | "memory";
  openWritable(relativePath: string): Promise<VaultWritable>;
  writeFile(relativePath: string, data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>;
  readText(relativePath: string): Promise<string | null>;
  readBlob(relativePath: string, mimeType?: string): Promise<Blob | null>;
  deletePath(relativePath: string): Promise<void>;
  clearAll(): Promise<void>;
  estimateUsage(): Promise<StorageUsageEstimate | null>;
}

export interface DirectoryWritableLike extends WritableStream<unknown> {
  write(data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>;
  close(): Promise<void>;
}

export interface DirectoryFileHandleLike {
  createWritable(): Promise<DirectoryWritableLike>;
}

export interface DirectoryHandleLike {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DirectoryFileHandleLike>;
  getDirectoryHandle?(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}

export interface BatchExportProgress {
  readonly completedFiles: number;
  readonly totalFiles: number;
  readonly currentFilename: string;
}

export interface BatchExportPlanEntry {
  readonly subdir: string | null;
  readonly filename: string;
  readonly opfsPath: string | null;
  readonly mimeType: string;
  readonly inlineText?: string;
}

interface VaultIndexFileV1 {
  readonly schemaVersion: 1;
  readonly items: readonly OutputFeedItem[];
}

export function createTakeFeedItem(take: RecordedTake, createdAtMs?: number): StoredTakeOutput {
  const ts = createdAtMs ?? parseIsoMs(take.endedAtIso) ?? parseIsoMs(take.startedAtIso) ?? Date.now();
  return { kind: "take", id: take.sessionId, createdAtMs: ts, take };
}

export function createPhotoFeedItem(photo: CapturedPhoto, createdAtMs?: number): StoredPhotoOutput {
  const ts = createdAtMs ?? parseIsoMs(photo.capturedAtIso) ?? Date.now();
  return { kind: "photo", id: photo.id, createdAtMs: ts, photo };
}

export function sortOutputFeedNewestFirst(items: readonly OutputFeedItem[]): readonly OutputFeedItem[] {
  return [...items].sort((a, b) => b.createdAtMs - a.createdAtMs);
}

export function countOutputMediaFiles(items: readonly OutputFeedItem[]): {
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly takeCount: number;
  readonly photoCount: number;
} {
  let totalFiles = 0;
  let totalBytes = 0;
  let takeCount = 0;
  let photoCount = 0;

  for (const item of items) {
    if (item.kind === "photo") {
      photoCount += 1;
      totalFiles += 1;
      totalBytes += item.photo.sizeBytes;
    } else {
      takeCount += 1;
      for (const stem of item.take.stems) {
        totalFiles += 1;
        totalBytes += stem.sizeBytes;
      }
    }
  }

  return { totalFiles, totalBytes, takeCount, photoCount };
}

export function serializeVaultIndex(items: readonly OutputFeedItem[]): string {
  const payload: VaultIndexFileV1 = {
    schemaVersion: 1,
    items: sortOutputFeedNewestFirst(items),
  };
  return JSON.stringify(payload);
}

export function parseVaultIndex(jsonText: string | null): readonly OutputFeedItem[] {
  if (!jsonText) return [];
  try {
    const parsed = JSON.parse(jsonText) as Partial<VaultIndexFileV1>;
    if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.items)) return [];
    const valid: OutputFeedItem[] = [];
    for (const entry of parsed.items) {
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string") continue;
      if (entry.kind === "photo" && entry.photo) {
        valid.push(entry);
      } else if (entry.kind === "take" && entry.take && Array.isArray(entry.take.stems)) {
        valid.push(entry);
      }
    }
    return sortOutputFeedNewestFirst(valid);
  } catch {
    return [];
  }
}

export async function saveVaultIndex(vault: VaultStorage, items: readonly OutputFeedItem[]): Promise<void> {
  await vault.writeFile(VAULT_INDEX_PATH, serializeVaultIndex(items));
}

export async function loadVaultIndex(vault: VaultStorage): Promise<readonly OutputFeedItem[]> {
  return parseVaultIndex(await vault.readText(VAULT_INDEX_PATH));
}

export function buildBatchExportPlan(items: readonly OutputFeedItem[]): readonly BatchExportPlanEntry[] {
  const plan: BatchExportPlanEntry[] = [];
  for (const item of items) {
    if (item.kind === "photo") {
      plan.push({
        subdir: null,
        filename: item.photo.filename,
        opfsPath: item.photo.opfsPath,
        mimeType: item.photo.mimeType,
      });
      continue;
    }

    const subdir = item.take.sessionId;
    for (const stem of item.take.stems) {
      plan.push({
        subdir,
        filename: stem.filename,
        opfsPath: stem.opfsPath,
        mimeType: stem.mimeType,
      });
    }
    plan.push({
      subdir,
      filename: `${item.take.sessionId}_session-manifest.json`,
      opfsPath: item.take.manifestPath,
      mimeType: "application/json",
      inlineText: item.take.manifestJson,
    });
  }
  return plan;
}

export async function exportOutputsToDirectory(
  items: readonly OutputFeedItem[],
  vault: VaultStorage,
  rootFolder: DirectoryHandleLike,
  onProgress?: (progress: BatchExportProgress) => void,
): Promise<{ readonly exportedFiles: number; readonly skippedFiles: number }> {
  const plan = buildBatchExportPlan(items);
  const totalFiles = plan.length;
  let exportedFiles = 0;
  let skippedFiles = 0;
  const subdirCache = new Map<string, DirectoryHandleLike>();

  const resolveDir = async (subdir: string | null): Promise<DirectoryHandleLike> => {
    if (!subdir || typeof rootFolder.getDirectoryHandle !== "function") return rootFolder;
    const cached = subdirCache.get(subdir);
    if (cached) return cached;
    const created = await rootFolder.getDirectoryHandle(subdir, { create: true });
    subdirCache.set(subdir, created);
    return created;
  };

  for (let i = 0; i < plan.length; i += 1) {
    const entry = plan[i];
    onProgress?.({ completedFiles: i, totalFiles, currentFilename: entry.filename });

    let sourceBlob: Blob | null = entry.opfsPath ? await vault.readBlob(entry.opfsPath, entry.mimeType) : null;
    if (!sourceBlob && entry.inlineText !== undefined) {
      sourceBlob = new Blob([entry.inlineText], { type: entry.mimeType });
    }
    if (!sourceBlob) {
      skippedFiles += 1;
      continue;
    }

    const targetDir = await resolveDir(entry.subdir);
    const fileHandle = await targetDir.getFileHandle(entry.filename, { create: true });
    const writable = await fileHandle.createWritable();

    if (typeof sourceBlob.stream === "function" && isWritableStreamLike(writable)) {
      await sourceBlob.stream().pipeTo(writable);
    } else {
      await writable.write(sourceBlob);
      await writable.close();
    }

    exportedFiles += 1;
  }

  onProgress?.({ completedFiles: totalFiles, totalFiles, currentFilename: "" });
  return { exportedFiles, skippedFiles };
}

export function createMemoryVaultStorage(): VaultStorage {
  const files = new Map<string, Uint8Array>();
  const normalizePath = (p: string): string => p.replace(/^\/+|\/+$/g, "");

  const toBytes = async (data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<Uint8Array> => {
    if (typeof data === "string") return new TextEncoder().encode(data);
    if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  };

  return {
    kind: "memory",

    async openWritable(relativePath: string): Promise<VaultWritable> {
      const key = normalizePath(relativePath);
      let buf = new Uint8Array(0);
      let cursor = 0;
      let aborted = false;

      const writeAt = (position: number, chunk: Uint8Array) => {
        const end = position + chunk.byteLength;
        if (end > buf.byteLength) {
          const grown = new Uint8Array(end);
          grown.set(buf, 0);
          buf = grown;
        }
        buf.set(chunk, position);
        cursor = end;
      };

      return {
        async write(data: VaultWriteData): Promise<void> {
          if (aborted) return;
          if (isPositionedWrite(data)) {
            writeAt(Math.max(0, Math.floor(data.position)), await toBytes(data.data));
          } else {
            writeAt(cursor, await toBytes(data));
          }
        },
        async close(): Promise<void> {
          if (!aborted) files.set(key, buf);
        },
        async abort(): Promise<void> {
          aborted = true;
        },
      };
    },

    async writeFile(relativePath: string, data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void> {
      files.set(normalizePath(relativePath), await toBytes(data));
    },

    async readText(relativePath: string): Promise<string | null> {
      const bytes = files.get(normalizePath(relativePath));
      return bytes ? new TextDecoder().decode(bytes) : null;
    },

    async readBlob(relativePath: string, mimeType?: string): Promise<Blob | null> {
      const bytes = files.get(normalizePath(relativePath));
      if (!bytes) return null;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const baseMime = mimeType ? mimeType.split(";")[0].trim() : "";
      return new Blob([copy.buffer], { type: baseMime });
    },

    async deletePath(relativePath: string): Promise<void> {
      const key = normalizePath(relativePath);
      files.delete(key);
      const prefix = `${key}/`;
      for (const existing of [...files.keys()]) {
        if (existing.startsWith(prefix)) files.delete(existing);
      }
    },

    async clearAll(): Promise<void> {
      files.clear();
    },

    async estimateUsage(): Promise<StorageUsageEstimate> {
      let usageBytes = 0;
      for (const bytes of files.values()) usageBytes += bytes.byteLength;
      return { usageBytes, quotaBytes: 0, persisted: false };
    },
  };
}

function isPositionedWrite(
  data: VaultWriteData,
): data is { readonly type: "write"; readonly position: number; readonly data: Blob | ArrayBuffer | ArrayBufferView | string } {
  return typeof data === "object" && data !== null && "type" in data && data.type === "write" && "position" in data;
}

function isWritableStreamLike(obj: unknown): obj is WritableStream<Uint8Array> {
  return typeof obj === "object" && obj !== null && typeof (obj as WritableStream).getWriter === "function";
}

function parseIsoMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}
