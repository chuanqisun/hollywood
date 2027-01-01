import { BehaviorSubject, type Observable } from "rxjs";
import { formatError, isAbortError } from "../../shared/format";
import { select } from "../../shared/rx";
import type { NotificationBus } from "../notifications/notification-bus";
import type { KeyValueStore } from "../preferences/kv-store";
import {
  clearExportFolderHandle,
  downloadBlob,
  downloadTextFile,
  ensureFolderWritePermission,
  loadExportFolderHandle,
  openMediaInNewTab,
  pickOutputFolder,
  revokeOpenedPreviewUrls,
  saveExportFolderHandle,
} from "./file-export";
import {
  createPhotoFeedItem,
  createTakeFeedItem,
  exportOutputsToDirectory,
  loadVaultIndex,
  saveVaultIndex,
  sortOutputFeedNewestFirst,
  type CapturedPhoto,
  type DirectoryHandleLike,
  type OutputFeedItem,
  type RecordedStem,
  type RecordedTake,
  type StorageUsageEstimate,
  type VaultStorage,
} from "./output-feed";

export interface StagedPhotoPayload {
  readonly initialPhoto: CapturedPhoto;
  readonly finalizeBlob: Promise<{ readonly blob: Blob; readonly width: number; readonly height: number; readonly mimeType: string }>;
}

export interface OutputsController {
  readonly items$: BehaviorSubject<readonly OutputFeedItem[]>;
  readonly exportFolder$: BehaviorSubject<DirectoryHandleLike | null>;
  readonly exportFolderName$: Observable<string | null>;
  readonly storageUsage$: BehaviorSubject<StorageUsageEstimate | null>;
  readonly vaultKind$: BehaviorSubject<"opfs" | "memory">;
  readonly exportingStatus$: BehaviorSubject<string | null>;

  getVault(): Promise<VaultStorage>;
  hydrate(): Promise<void>;
  addTake(take: RecordedTake, createdAtMs?: number): Promise<void>;
  stagePhoto(staged: StagedPhotoPayload): void;
  openStem(stem: RecordedStem): void;
  openPhoto(photo: CapturedPhoto): void;
  downloadStem(stem: RecordedStem): Promise<void>;
  downloadPhoto(photo: CapturedPhoto): Promise<void>;
  downloadManifest(take: RecordedTake): void;
  pickExportFolder(): Promise<void>;
  clearExportFolder(): void;
  exportItems(items: readonly OutputFeedItem[]): Promise<void>;
  deleteOutput(id: string): Promise<void>;
  deleteStem(sessionId: string, stemId: string): Promise<void>;
  clearAll(): Promise<void>;
  dispose(): void;
}

export function createOutputsController(deps: {
  readonly vaultPromise: Promise<VaultStorage>;
  readonly kv: KeyValueStore;
  readonly notifications: NotificationBus;
}): OutputsController {
  const items$ = new BehaviorSubject<readonly OutputFeedItem[]>([]);
  const exportFolder$ = new BehaviorSubject<DirectoryHandleLike | null>(null);
  const storageUsage$ = new BehaviorSubject<StorageUsageEstimate | null>(null);
  const vaultKind$ = new BehaviorSubject<"opfs" | "memory">("opfs");
  const exportingStatus$ = new BehaviorSubject<string | null>(null);
  const pendingPhotoBlobs = new Map<string, Promise<Blob | null>>();

  const exportFolderName$ = select(exportFolder$, (f) => f?.name ?? null);

  const refreshUsage = async (): Promise<void> => {
    try {
      storageUsage$.next(await (await deps.vaultPromise).estimateUsage());
    } catch {
      // Non-fatal
    }
  };

  const persistIndex = async (): Promise<void> => {
    try {
      await saveVaultIndex(await deps.vaultPromise, items$.value);
      await refreshUsage();
    } catch (err) {
      deps.notifications.error(`Failed to save storage index: ${formatError(err)}`);
    }
  };

  const readStemBlob = async (stem: RecordedStem): Promise<Blob | null> =>
    stem.opfsPath ? (await deps.vaultPromise).readBlob(stem.opfsPath, stem.mimeType) : null;

  const readPhotoBlob = async (photo: CapturedPhoto): Promise<Blob | null> => {
    const pending = await pendingPhotoBlobs.get(photo.id);
    if (pending) return pending;
    const latest = items$.value.find((item) => item.kind === "photo" && item.id === photo.id);
    const resolved = latest?.kind === "photo" ? latest.photo : photo;
    return resolved.opfsPath ? (await deps.vaultPromise).readBlob(resolved.opfsPath, resolved.mimeType) : null;
  };

  const openBlob = (load: () => Promise<Blob | null>, filename: string) => {
    void openMediaInNewTab(load)
      .then((opened) => {
        if (!opened) deps.notifications.error(`Unavailable in storage: ${filename}`);
      })
      .catch((err) => deps.notifications.error(`Failed to open ${filename}: ${formatError(err)}`));
  };

  const saveBlob = async (load: () => Promise<Blob | null>, filename: string) => {
    try {
      const blob = await load();
      if (!blob) deps.notifications.error(`Unavailable in storage: ${filename}`);
      else downloadBlob(blob, filename);
    } catch (err) {
      deps.notifications.error(`Download failed: ${formatError(err)}`);
    }
  };

  return {
    items$,
    exportFolder$,
    exportFolderName$,
    storageUsage$,
    vaultKind$,
    exportingStatus$,
    getVault: () => deps.vaultPromise,

    async hydrate() {
      try {
        const vault = await deps.vaultPromise;
        vaultKind$.next(vault.kind);
        const restored = await loadVaultIndex(vault);
        if (restored.length > 0) items$.next(sortOutputFeedNewestFirst(restored));
        await refreshUsage();
      } catch {
        // Non-fatal
      }
      const savedFolder = await loadExportFolderHandle(deps.kv);
      if (savedFolder) exportFolder$.next(savedFolder);
    },

    async addTake(take, createdAtMs) {
      const item = createTakeFeedItem(take, createdAtMs);
      items$.next(sortOutputFeedNewestFirst([item, ...items$.value.filter((x) => x.id !== item.id)]));
      await persistIndex();
    },

    stagePhoto({ initialPhoto, finalizeBlob }) {
      const item = createPhotoFeedItem(initialPhoto);
      items$.next(sortOutputFeedNewestFirst([item, ...items$.value.filter((x) => x.id !== item.id)]));

      const task = (async (): Promise<Blob | null> => {
        try {
          const encoded = await finalizeBlob;
          if (!items$.value.some((x) => x.id === initialPhoto.id)) return null;

          const vault = await deps.vaultPromise;
          const opfsPath = `photos/${initialPhoto.filename}`;
          await vault.writeFile(opfsPath, encoded.blob);

          if (!items$.value.some((x) => x.id === initialPhoto.id)) {
            await vault.deletePath(opfsPath);
            return null;
          }

          items$.next(
            items$.value.map((x) =>
              x.kind === "photo" && x.id === initialPhoto.id
                ? {
                    ...x,
                    photo: {
                      ...x.photo,
                      width: encoded.width || x.photo.width,
                      height: encoded.height || x.photo.height,
                      mimeType: encoded.mimeType || x.photo.mimeType,
                      sizeBytes: encoded.blob.size,
                      opfsPath,
                    },
                  }
                : x,
            ),
          );
          await persistIndex();
          deps.notifications.info(`Captured ${initialPhoto.filename} (${encoded.width}×${encoded.height})`);
          return encoded.blob;
        } catch (err) {
          items$.next(items$.value.filter((x) => x.id !== initialPhoto.id));
          deps.notifications.error(`Snap encode/save failed: ${formatError(err)}`);
          return null;
        } finally {
          pendingPhotoBlobs.delete(initialPhoto.id);
        }
      })();

      pendingPhotoBlobs.set(initialPhoto.id, task);
    },

    openStem: (stem) => openBlob(() => readStemBlob(stem), stem.filename),
    openPhoto: (photo) => openBlob(() => readPhotoBlob(photo), photo.filename),
    downloadStem: (stem) => saveBlob(() => readStemBlob(stem), stem.filename),
    downloadPhoto: (photo) => saveBlob(() => readPhotoBlob(photo), photo.filename),
    downloadManifest: (take) => downloadTextFile(take.manifestJson, `${take.sessionId}_session-manifest.json`),

    async pickExportFolder() {
      try {
        const folder = await pickOutputFolder();
        exportFolder$.next(folder);
        await saveExportFolderHandle(deps.kv, folder);
        deps.notifications.info(`Batch export folder set: ${folder.name}`);
      } catch (err) {
        if (!isAbortError(err)) deps.notifications.error(`Folder picker failed: ${formatError(err)}`);
      }
    },

    clearExportFolder() {
      exportFolder$.next(null);
      void clearExportFolderHandle(deps.kv);
      deps.notifications.info("Cleared saved export folder");
    },

    async exportItems(selected) {
      if (selected.length === 0 || exportingStatus$.value !== null) return;
      try {
        if (pendingPhotoBlobs.size > 0) await Promise.allSettled(pendingPhotoBlobs.values());
        const idSet = new Set(selected.map((i) => i.id));
        const resolved = items$.value.filter((i) => idSet.has(i.id));
        if (resolved.length === 0) return;

        let folder = exportFolder$.value;
        if (!folder || !(await ensureFolderWritePermission(folder))) {
          folder = await pickOutputFolder();
          exportFolder$.next(folder);
          await saveExportFolderHandle(deps.kv, folder);
        }

        exportingStatus$.next("Exporting…");
        const result = await exportOutputsToDirectory(resolved, await deps.vaultPromise, folder, (p) => {
          if (p.totalFiles > 0) exportingStatus$.next(`Exporting ${p.completedFiles}/${p.totalFiles}…`);
        });
        deps.notifications.info(
          `Exported ${result.exportedFiles} file${result.exportedFiles === 1 ? "" : "s"} to ${folder.name}${result.skippedFiles > 0 ? ` (${result.skippedFiles} missing)` : ""}.`,
        );
      } catch (err) {
        if (!isAbortError(err)) deps.notifications.error(`Batch export failed: ${formatError(err)}`);
      } finally {
        exportingStatus$.next(null);
      }
    },

    async deleteOutput(id) {
      const target = items$.value.find((x) => x.id === id);
      if (!target) return;
      items$.next(items$.value.filter((x) => x.id !== id));
      try {
        const vault = await deps.vaultPromise;
        if (target.kind === "photo") {
          if (target.photo.opfsPath) await vault.deletePath(target.photo.opfsPath);
        } else {
          await vault.deletePath(`takes/${target.take.sessionId}`);
        }
        await persistIndex();
      } catch (err) {
        deps.notifications.error(`Delete failed: ${formatError(err)}`);
      }
    },

    async deleteStem(sessionId, stemId) {
      const target = items$.value.find((x) => x.kind === "take" && x.id === sessionId);
      if (!target || target.kind !== "take") return;
      const stem = target.take.stems.find((s) => s.id === stemId);
      if (!stem) return;

      const remaining = target.take.stems.filter((s) => s.id !== stemId);
      items$.next(
        remaining.length === 0
          ? items$.value.filter((x) => x.id !== sessionId)
          : items$.value.map((x) => (x.id === sessionId ? { ...target, take: { ...target.take, stems: remaining } } : x)),
      );

      try {
        const vault = await deps.vaultPromise;
        if (remaining.length === 0) await vault.deletePath(`takes/${sessionId}`);
        else if (stem.opfsPath) await vault.deletePath(stem.opfsPath);
        await persistIndex();
      } catch (err) {
        deps.notifications.error(`Delete stem failed: ${formatError(err)}`);
      }
    },

    async clearAll() {
      items$.next([]);
      revokeOpenedPreviewUrls();
      try {
        await (await deps.vaultPromise).clearAll();
        await refreshUsage();
        deps.notifications.info("Cleared all recordings from local storage.");
      } catch (err) {
        deps.notifications.error(`Clear storage failed: ${formatError(err)}`);
      }
    },

    dispose: revokeOpenedPreviewUrls,
  };
}
