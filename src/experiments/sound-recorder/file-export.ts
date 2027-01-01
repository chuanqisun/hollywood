import type { DirectoryHandleLike, DirectoryTarget, WindowWithDirectoryPicker } from "./types";

export async function pickOutputDirectory(): Promise<DirectoryTarget> {
  const win = typeof window !== "undefined" ? (window as WindowWithDirectoryPicker) : null;
  if (!win || typeof win.showDirectoryPicker !== "function") {
    return {
      handle: null,
      name: null,
      error: "window.showDirectoryPicker() is not supported in this browser (Chromium-only).",
    };
  }

  try {
    const handle = await win.showDirectoryPicker({ mode: "readwrite" });
    return {
      handle,
      name: handle.name,
      error: null,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { handle: null, name: null, error: null };
    }
    return {
      handle: null,
      name: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function writeFileToDirectory(
  dirHandle: DirectoryHandleLike,
  fileName: string,
  content: Blob | string,
): Promise<{ ok: boolean; error: string | null }> {
  try {
    const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return { ok: true, error: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
