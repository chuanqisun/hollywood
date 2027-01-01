import type { KeyValueStore } from "../preferences/kv-store";
import type { DirectoryHandleLike } from "./output-feed";

interface DirectoryPickerHost {
  showDirectoryPicker?: (options?: { id?: string; mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
}

const EXPORT_FOLDER_KEY = "handle:export-folder";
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
    if ((await folder.queryPermission({ mode: "readwrite" })) === "granted") return true;
  }
  if (typeof folder.requestPermission === "function") {
    return (await folder.requestPermission({ mode: "readwrite" })) === "granted";
  }
  return true;
}

export async function saveExportFolderHandle(kv: KeyValueStore, folder: DirectoryHandleLike): Promise<void> {
  try {
    await kv.set(EXPORT_FOLDER_KEY, folder);
  } catch {
    // Non-fatal if IndexedDB rejects structured clone
  }
}

export async function loadExportFolderHandle(kv: KeyValueStore): Promise<DirectoryHandleLike | null> {
  try {
    const val = await kv.get<DirectoryHandleLike>(EXPORT_FOLDER_KEY);
    return val && typeof val.getFileHandle === "function" ? val : null;
  } catch {
    return null;
  }
}

export async function clearExportFolderHandle(kv: KeyValueStore): Promise<void> {
  try {
    await kv.del(EXPORT_FOLDER_KEY);
  } catch {
    // Non-fatal
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadTextFile(text: string, filename: string, mimeType = "application/json"): void {
  downloadBlob(new Blob([text], { type: mimeType }), filename);
}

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
  for (const url of openedPreviewUrls) URL.revokeObjectURL(url);
  openedPreviewUrls.clear();
}
