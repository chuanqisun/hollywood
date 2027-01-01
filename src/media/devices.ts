import { Observable } from "rxjs";
import type { DeviceOption } from "../core/types";

export interface DeviceInventory {
  readonly cameras: readonly DeviceOption[];
  readonly mics: readonly DeviceOption[];
  readonly speakers: readonly DeviceOption[];
}

export async function enumerateMediaDevices(): Promise<DeviceInventory> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
    return { cameras: [], mics: [], speakers: [] };
  }

  const raw = await navigator.mediaDevices.enumerateDevices();
  const cameras: DeviceOption[] = [];
  const mics: DeviceOption[] = [];
  const speakers: DeviceOption[] = [];

  for (const d of raw) {
    const option: DeviceOption = {
      deviceId: d.deviceId,
      groupId: d.groupId,
      kind: d.kind,
      label: d.label || fallbackLabel(d.kind, d.kind === "videoinput" ? cameras.length + 1 : d.kind === "audioinput" ? mics.length + 1 : speakers.length + 1),
    };
    if (d.kind === "videoinput") cameras.push(option);
    else if (d.kind === "audioinput") mics.push(option);
    else if (d.kind === "audiooutput") speakers.push(option);
  }

  return { cameras, mics, speakers };
}

export async function unlockDevicePermissions(options: { readonly video?: boolean; readonly audio?: boolean; readonly ptz?: boolean }): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    return;
  }

  const constraints: MediaStreamConstraints = {
    video: options.video ? (options.ptz ? ({ pan: true, tilt: true, zoom: true } as MediaTrackConstraints) : true) : false,
    audio: Boolean(options.audio),
  };

  if (!constraints.video && !constraints.audio) return;

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    for (const track of stream.getTracks()) track.stop();
  } catch {
    // Fallback without PTZ or try audio/video individually so partial permissions still populate labels
    if (options.video) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        for (const t of s.getTracks()) t.stop();
      } catch {
        // ignore
      }
    }
    if (options.audio) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        for (const t of s.getTracks()) t.stop();
      } catch {
        // ignore
      }
    }
  }
}

export async function selectAudioOutputDevice(): Promise<DeviceOption | null> {
  const mediaDevices = typeof navigator !== "undefined" ? (navigator.mediaDevices as unknown as { selectAudioOutput?: () => Promise<MediaDeviceInfo> }) : null;
  if (!mediaDevices || typeof mediaDevices.selectAudioOutput !== "function") {
    return null;
  }
  const info = await mediaDevices.selectAudioOutput();
  return {
    deviceId: info.deviceId,
    groupId: info.groupId,
    kind: info.kind,
    label: info.label || "Selected Output",
  };
}

export function observeDeviceChanges(): Observable<void> {
  return new Observable((subscriber) => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.addEventListener !== "function") {
      return;
    }
    const handler = () => subscriber.next();
    navigator.mediaDevices.addEventListener("devicechange", handler);
    return () => navigator.mediaDevices.removeEventListener("devicechange", handler);
  });
}

function fallbackLabel(kind: MediaDeviceKind, index: number): string {
  if (kind === "videoinput") return `Camera ${index}`;
  if (kind === "audioinput") return `Microphone ${index}`;
  return `Speaker ${index}`;
}
