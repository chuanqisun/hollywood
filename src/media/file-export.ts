import type { DirectoryHandleLike } from "../core/types";

interface DirectoryPickerHost {
  showDirectoryPicker?: (options?: { id?: string; mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
}

const IDB_NAME = "recorder-export-prefs";
const IDB_STORE = "handles";
const EXPORT_FOLDER_KEY = "export-folder";

const openedPreviewUrls = new Set<string>();

export async function pickOutputFolder(): Promise<DirectoryHandleLike> {
  const host = globalThis as unknown as DirectoryPickerHost;
  if (typeof host.showDirectoryPicker !== "function") {
    throw new Error("showDirectoryPicker is not supported in this browser.");
  }
  return host.showDirectoryPicker({ id: "recorder-export", mode: "readwrite" });
}

export async function ensureFolderWritePermission(folder: DirectoryHandleLike): Promise<boolean> {
  if (typeof folder.queryPermission === "function") {
    const status = await folder.queryPermission({ mode: "readwrite" });
    if (status === "granted") return true;
  }
  if (typeof folder.requestPermission === "function") {
    const status = await folder.requestPermission({ mode: "readwrite" });
    return status === "granted";
  }
  return true;
}

export async function saveExportFolderHandle(folder: DirectoryHandleLike): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(folder, EXPORT_FOLDER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if IndexedDB rejects structured clone
  } finally {
    db.close();
  }
}

export async function loadExportFolderHandle(): Promise<DirectoryHandleLike | null> {
  const db = await openHandleDb();
  if (!db) return null;
  try {
    return await new Promise<DirectoryHandleLike | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(EXPORT_FOLDER_KEY);
      req.onsuccess = () => {
        const val = req.result as DirectoryHandleLike | undefined;
        resolve(val && typeof val.getFileHandle === "function" ? val : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function clearExportFolderHandle(): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(EXPORT_FOLDER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export function downloadObjectUrl(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  downloadObjectUrl(url, filename);
  // Generous delay so multi-GB disk-backed OPFS downloads complete before revocation
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadTextFile(text: string, filename: string, mimeType = "application/json"): void {
  const blob = new Blob([text], { type: mimeType });
  downloadBlob(blob, filename);
}

/**
 * Opens a disk-backed OPFS media file (video, audio, or image) in a new browser tab.
 * Opens the tab synchronously inside the click gesture so popup blockers don't block it,
 * then navigates directly to the typed `blob:` URL so Chromium's native media/image viewer plays it.
 */
export async function openMediaInNewTab(loadBlob: () => Promise<Blob | null>): Promise<boolean> {
  const popup = window.open("", "_blank");
  try {
    const blob = await loadBlob();
    if (!blob) {
      popup?.close();
      return false;
    }
    const url = URL.createObjectURL(blob);
    openedPreviewUrls.add(url);
    if (popup && !popup.closed) {
      popup.location.replace(url);
      return true;
    }
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.click();
    return true;
  } catch (err) {
    popup?.close();
    throw err;
  }
}

export function revokeOpenedPreviewUrls(): void {
  for (const url of openedPreviewUrls) {
    URL.revokeObjectURL(url);
  }
  openedPreviewUrls.clear();
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
