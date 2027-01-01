import { createMemoryVaultStorage } from "../core/output-feed";
import type { StorageUsageEstimate, VaultStorage, VaultWritable, VaultWriteData } from "../core/types";

const OPFS_ROOT_FOLDER = "recorder-vault";

interface OpfsDirectoryHandle {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries?(): AsyncIterableIterator<[string, unknown]>;
}

interface OpfsFileHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<VaultWritable>;
}

interface StorageManagerWithOpfs {
  getDirectory?: () => Promise<OpfsDirectoryHandle>;
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
}

/**
 * Creates an Origin Private File System (OPFS) backed vault storage under `recorder-vault/`.
 * Requests persistent storage silently and falls back to in-memory storage if OPFS is unavailable.
 */
export async function createBrowserVaultStorage(): Promise<VaultStorage> {
  const storage = typeof navigator !== "undefined" ? (navigator.storage as unknown as StorageManagerWithOpfs | undefined) : undefined;
  if (!storage || typeof storage.getDirectory !== "function") {
    return createMemoryVaultStorage();
  }

  let rootDir: OpfsDirectoryHandle;
  try {
    const opfsRoot = await storage.getDirectory();
    rootDir = await opfsRoot.getDirectoryHandle(OPFS_ROOT_FOLDER, { create: true });
  } catch {
    return createMemoryVaultStorage();
  }

  // Ask browser for persistent quota silently (no user prompt in Chromium when granted heuristically)
  if (typeof storage.persist === "function") {
    void storage.persist().catch(() => {});
  }

  const splitPath = (relativePath: string): { readonly dirs: readonly string[]; readonly file: string } => {
    const parts = relativePath
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter((p) => p.length > 0 && p !== "." && p !== "..");
    if (parts.length === 0) {
      throw new Error(`Invalid vault path: ${relativePath}`);
    }
    return { dirs: parts.slice(0, -1), file: parts[parts.length - 1] };
  };

  const resolveParent = async (dirs: readonly string[], create: boolean): Promise<OpfsDirectoryHandle | null> => {
    let cur = rootDir;
    for (const seg of dirs) {
      try {
        cur = await cur.getDirectoryHandle(seg, { create });
      } catch {
        return null;
      }
    }
    return cur;
  };

  const openWritable = async (relativePath: string): Promise<VaultWritable> => {
    const { dirs, file } = splitPath(relativePath);
    const parent = await resolveParent(dirs, true);
    if (!parent) throw new Error(`Could not create vault directory for ${relativePath}`);
    const handle = await parent.getFileHandle(file, { create: true });
    const rawWritable = await handle.createWritable();
    return {
      write: (data: VaultWriteData) => rawWritable.write(data),
      close: () => rawWritable.close(),
      abort: rawWritable.abort ? () => rawWritable.abort!() : undefined,
    };
  };

  const readBlob = async (relativePath: string, mimeType?: string): Promise<Blob | null> => {
    const { dirs, file } = splitPath(relativePath);
    const parent = await resolveParent(dirs, false);
    if (!parent) return null;
    try {
      const handle = await parent.getFileHandle(file, { create: false });
      const diskFile = await handle.getFile();
      const baseMime = mimeType ? mimeType.split(";")[0].trim() : "";
      // Zero-copy disk-backed slice with clean base Content-Type so new-tab media/image viewers play natively
      if (baseMime && diskFile.type !== baseMime) {
        return diskFile.slice(0, diskFile.size, baseMime);
      }
      return diskFile;
    } catch {
      return null;
    }
  };

  return {
    kind: "opfs",
    openWritable,

    async writeFile(relativePath: string, data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void> {
      const writable = await openWritable(relativePath);
      try {
        await writable.write(data);
        await writable.close();
      } catch (err) {
        await writable.abort?.().catch(() => {});
        throw err;
      }
    },

    async readText(relativePath: string): Promise<string | null> {
      const blob = await readBlob(relativePath, "application/json");
      if (!blob) return null;
      return blob.text();
    },

    readBlob,

    async deletePath(relativePath: string): Promise<void> {
      const { dirs, file } = splitPath(relativePath);
      const parent = await resolveParent(dirs, false);
      if (!parent) return;
      try {
        await parent.removeEntry(file, { recursive: true });
      } catch {
        // Ignore NotFoundError
      }
    },

    async clearAll(): Promise<void> {
      try {
        const opfsRoot = await storage.getDirectory!();
        await opfsRoot.removeEntry(OPFS_ROOT_FOLDER, { recursive: true }).catch(() => {});
        rootDir = await opfsRoot.getDirectoryHandle(OPFS_ROOT_FOLDER, { create: true });
      } catch {
        // Fallback: remove entries individually
        if (typeof rootDir.entries === "function") {
          const names: string[] = [];
          for await (const [name] of rootDir.entries()) {
            names.push(name);
          }
          for (const name of names) {
            await rootDir.removeEntry(name, { recursive: true }).catch(() => {});
          }
        }
      }
    },

    async estimateUsage(): Promise<StorageUsageEstimate | null> {
      try {
        const est = typeof storage.estimate === "function" ? await storage.estimate() : {};
        const persisted = typeof storage.persisted === "function" ? await storage.persisted() : false;
        return {
          usageBytes: typeof est.usage === "number" ? est.usage : 0,
          quotaBytes: typeof est.quota === "number" ? est.quota : 0,
          persisted: Boolean(persisted),
        };
      } catch {
        return null;
      }
    },
  };
}
