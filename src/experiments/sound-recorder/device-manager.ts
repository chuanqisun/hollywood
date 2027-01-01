import { Observable } from "rxjs";
import type { DeviceInventory, MediaDevicesExtended } from "./types";

export const INITIAL_DEVICE_INVENTORY: DeviceInventory = {
  audioInputs: [],
  audioOutputs: [],
  permissionUnlocked: false,
  lastUpdatedAt: null,
  error: null,
};

export async function enumerateAudioDevices(): Promise<DeviceInventory> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return {
      ...INITIAL_DEVICE_INVENTORY,
      error: "navigator.mediaDevices.enumerateDevices is unavailable in this environment.",
    };
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter((device) => device.kind === "audioinput");
    const audioOutputs = devices.filter((device) => device.kind === "audiooutput");
    const permissionUnlocked = [...audioInputs, ...audioOutputs].some((device) => device.label.trim().length > 0);

    return {
      audioInputs,
      audioOutputs,
      permissionUnlocked,
      lastUpdatedAt: new Date().toLocaleTimeString(),
      error: null,
    };
  } catch (error) {
    return {
      ...INITIAL_DEVICE_INVENTORY,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function unlockAudioDevices(): Promise<DeviceInventory> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return {
      ...INITIAL_DEVICE_INVENTORY,
      error: "navigator.mediaDevices.getUserMedia is unavailable in this environment.",
    };
  }

  let tempStream: MediaStream | null = null;
  try {
    tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (error) {
    const base = await enumerateAudioDevices();
    return {
      ...base,
      error: `Microphone permission error: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    tempStream?.getTracks().forEach((track) => track.stop());
  }

  return enumerateAudioDevices();
}

export async function selectAudioOutputDevice(): Promise<{ device: MediaDeviceInfo | null; error: string | null }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) {
    return { device: null, error: "navigator.mediaDevices is unavailable." };
  }

  const mediaDevices = navigator.mediaDevices as MediaDevicesExtended;
  if (typeof mediaDevices.selectAudioOutput !== "function") {
    return { device: null, error: "navigator.mediaDevices.selectAudioOutput() is not supported in this browser." };
  }

  try {
    const device = await mediaDevices.selectAudioOutput();
    return { device, error: null };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { device: null, error: null };
    }
    return { device: null, error: error instanceof Error ? error.message : String(error) };
  }
}

export function observeDeviceChanges(): Observable<void> {
  return new Observable<void>((subscriber) => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) {
      return;
    }

    const handleChange = () => subscriber.next();
    navigator.mediaDevices.addEventListener("devicechange", handleChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", handleChange);
    };
  });
}

export function formatDeviceLabel(device: MediaDeviceInfo, index: number, fallbackPrefix: string): string {
  if (device.label.trim().length > 0) return device.label;
  if (device.deviceId === "default") return `${fallbackPrefix} (System Default)`;
  if (device.deviceId === "communications") return `${fallbackPrefix} (Communications)`;
  const shortId = device.deviceId ? ` (${device.deviceId.slice(0, 8)}…)` : "";
  return `${fallbackPrefix} ${index + 1}${shortId}`;
}
