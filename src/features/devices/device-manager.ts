import { BehaviorSubject, map, Observable } from "rxjs";
import { formatError, isAbortError } from "../../shared/format";
import type { DeviceOption } from "../../shared/media-types";

export interface DeviceInventory {
  readonly cameras: readonly DeviceOption[];
  readonly mics: readonly DeviceOption[];
  readonly speakers: readonly DeviceOption[];
}

export interface DeviceManager {
  readonly inventory$: BehaviorSubject<DeviceInventory>;
  readonly cameras$: Observable<readonly DeviceOption[]>;
  readonly mics$: Observable<readonly DeviceOption[]>;
  readonly speakers$: Observable<readonly DeviceOption[]>;
  readonly deviceChanges$: Observable<void>;
  refresh(unlock?: boolean): Promise<void>;
  selectAudioOutput(): Promise<DeviceOption | null>;
}

const EMPTY_INVENTORY: DeviceInventory = { cameras: [], mics: [], speakers: [] };

export function pickNextUnopenedDevice(availableDevices: readonly DeviceOption[], openedDeviceIds: ReadonlySet<string>): DeviceOption | undefined {
  return availableDevices.find((d) => d.deviceId && !openedDeviceIds.has(d.deviceId));
}

export function createDeviceManager(options?: { readonly onInfo?: (text: string) => void; readonly onError?: (text: string) => void }): DeviceManager {
  const inventory$ = new BehaviorSubject<DeviceInventory>(EMPTY_INVENTORY);
  const cameras$ = inventory$.pipe(map((d) => d.cameras));
  const mics$ = inventory$.pipe(map((d) => d.mics));
  const speakers$ = inventory$.pipe(map((d) => d.speakers));

  const refresh = async (unlock = false): Promise<void> => {
    try {
      if (unlock) await unlockDevicePermissions();
      inventory$.next(await enumerateMediaDevices());
    } catch (err) {
      options?.onError?.(`Device enumeration failed: ${formatError(err)}`);
    }
  };

  const selectAudioOutput = async (): Promise<DeviceOption | null> => {
    const mediaDevices =
      typeof navigator !== "undefined" ? (navigator.mediaDevices as unknown as { selectAudioOutput?: () => Promise<MediaDeviceInfo> }) : null;
    if (!mediaDevices || typeof mediaDevices.selectAudioOutput !== "function") return null;
    try {
      const info = await mediaDevices.selectAudioOutput();
      const option: DeviceOption = {
        deviceId: info.deviceId,
        groupId: info.groupId,
        kind: info.kind,
        label: info.label || "Selected Output",
      };
      await refresh(false);
      options?.onInfo?.(`Audio output available: ${option.label}`);
      return option;
    } catch (err) {
      if (!isAbortError(err)) {
        options?.onError?.(`Output selection failed: ${formatError(err)}`);
      }
      return null;
    }
  };

  const deviceChanges$ = new Observable<void>((subscriber) => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.addEventListener !== "function") {
      return;
    }
    const handler = () => {
      void refresh(false);
      subscriber.next();
    };
    navigator.mediaDevices.addEventListener("devicechange", handler);
    return () => navigator.mediaDevices.removeEventListener("devicechange", handler);
  });

  return {
    inventory$,
    cameras$,
    mics$,
    speakers$,
    deviceChanges$,
    refresh,
    selectAudioOutput,
  };
}

export async function enumerateMediaDevices(): Promise<DeviceInventory> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
    return EMPTY_INVENTORY;
  }

  const raw = await navigator.mediaDevices.enumerateDevices();
  const cameras: DeviceOption[] = [];
  const mics: DeviceOption[] = [];
  const speakers: DeviceOption[] = [];

  for (const d of raw) {
    const fallbackIndex = d.kind === "videoinput" ? cameras.length + 1 : d.kind === "audioinput" ? mics.length + 1 : speakers.length + 1;
    const option: DeviceOption = {
      deviceId: d.deviceId,
      groupId: d.groupId,
      kind: d.kind,
      label: d.label || fallbackLabel(d.kind, fallbackIndex),
    };
    if (d.kind === "videoinput") cameras.push(option);
    else if (d.kind === "audioinput") mics.push(option);
    else if (d.kind === "audiooutput") speakers.push(option);
  }

  return { cameras, mics, speakers };
}

async function unlockDevicePermissions(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    for (const track of stream.getTracks()) track.stop();
  } catch {
    for (const constraints of [
      { video: true, audio: false },
      { video: false, audio: true },
    ]) {
      try {
        const s = await navigator.mediaDevices.getUserMedia(constraints);
        for (const t of s.getTracks()) t.stop();
      } catch {
        // Partial permission unlock is fine
      }
    }
  }
}

function fallbackLabel(kind: MediaDeviceKind, index: number): string {
  if (kind === "videoinput") return `Camera ${index}`;
  if (kind === "audioinput") return `Microphone ${index}`;
  return `Speaker ${index}`;
}
