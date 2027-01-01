import type { CapturedPhoto, DirectoryHandleLike } from "../core/types";

interface DirectoryPickerHost {
  showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
}

export async function pickOutputFolder(): Promise<DirectoryHandleLike> {
  const host = globalThis as unknown as DirectoryPickerHost;
  if (typeof host.showDirectoryPicker !== "function") {
    throw new Error("showDirectoryPicker is not supported in this browser.");
  }
  return host.showDirectoryPicker({ mode: "readwrite" });
}

export function downloadObjectUrl(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
}

export function downloadTextFile(text: string, filename: string, mimeType = "application/json"): void {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  downloadObjectUrl(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function savePhotosToFolder(photos: readonly CapturedPhoto[], folder: DirectoryHandleLike): Promise<number> {
  let saved = 0;
  for (const photo of photos) {
    const fileHandle = await folder.getFileHandle(photo.filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(photo.blob);
    await writable.close();
    saved += 1;
  }
  return saved;
}
