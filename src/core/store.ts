import { BehaviorSubject, distinctUntilChanged, map, type Observable } from "rxjs";
import { createPhotoFeedItem, createTakeFeedItem, sortOutputFeedNewestFirst } from "./output-feed";
import type {
  CapturedPhoto,
  DeviceOption,
  DirectoryHandleLike,
  EnvironmentCapabilities,
  OutputFeedItem,
  RecordedStem,
  RecordedTake,
  RecordingDefaults,
  SourceEntry,
  SourceState,
  StorageUsageEstimate,
  TransportState,
} from "./types";

export interface RecorderStoreDeps {
  readonly capabilities: EnvironmentCapabilities;
  readonly revokeObjectUrl?: (url: string) => void;
}

export interface StatusNotification {
  readonly id: number;
  readonly kind: "info" | "error";
  readonly text: string;
  readonly timestampMs: number;
}

export interface DisplayAudioPrefs {
  readonly restrictOwnAudio: boolean;
  readonly suppressLocalAudioPlayback: boolean;
}

export const DEFAULT_DISPLAY_AUDIO_PREFS: DisplayAudioPrefs = {
  restrictOwnAudio: true,
  suppressLocalAudioPlayback: false,
};

export const MAX_NOTIFICATION_HISTORY = 100;

export interface RecorderStore {
  readonly sources$: BehaviorSubject<readonly SourceEntry[]>;
  readonly expandedIds$: BehaviorSubject<readonly string[]>;
  readonly allowMultipleExpanded$: BehaviorSubject<boolean>;
  readonly displayAudioPrefs$: BehaviorSubject<DisplayAudioPrefs>;
  readonly recordingDefaults: RecordingDefaults;
  readonly outputFolder$: BehaviorSubject<DirectoryHandleLike | null>;
  readonly storageUsage$: BehaviorSubject<StorageUsageEstimate | null>;
  readonly transport$: BehaviorSubject<TransportState>;
  readonly outputs$: BehaviorSubject<readonly OutputFeedItem[]>;
  readonly notifications$: BehaviorSubject<readonly StatusNotification[]>;

  // Derived observables
  readonly armedCount$: Observable<number>;
  readonly cameraCount$: Observable<number>;
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly latestNotification$: Observable<StatusNotification | null>;

  // Actions
  addSource(entry: SourceEntry, options?: { readonly expand?: boolean }): void;
  removeSource(id: string): SourceEntry | null;
  moveSource(id: string, direction: -1 | 1): void;
  updateSourceState<T extends SourceState>(id: string, updater: (prev: T) => T): void;
  toggleExpand(id: string, multiOverride?: boolean): void;
  collapseAll(): void;
  setAllowMultipleExpanded(allow: boolean): void;
  setDisplayAudioPrefs(patch: Partial<DisplayAudioPrefs>): void;
  setOutputFolder(folder: DirectoryHandleLike | null): void;
  setStorageUsage(usage: StorageUsageEstimate | null): void;
  setTransport(patch: Partial<TransportState>): void;
  hydrateOutputs(items: readonly OutputFeedItem[]): void;
  addTake(take: RecordedTake, createdAtMs?: number): void;
  addPhoto(photo: CapturedPhoto, createdAtMs?: number): void;
  updatePhoto(photoId: string, updater: (prev: CapturedPhoto) => CapturedPhoto): void;
  removeOutput(id: string): OutputFeedItem | null;
  removeStemFromTake(sessionId: string, stemId: string): { readonly removedStem: RecordedStem | null; readonly takeRemoved: boolean };
  clearOutputs(): readonly OutputFeedItem[];
  pushNotification(notification: { readonly kind: "info" | "error"; readonly text: string }, nowMs?: number): void;
  clearNotifications(): void;
}

export function createRecordingDefaults(capabilities: EnvironmentCapabilities): RecordingDefaults {
  return {
    videoMimeType: capabilities.videoMimeTypes[0] ?? "",
    videoBitsPerSecond: 12_000_000,
    audioEngine: "wav-16",
    audioMimeType: capabilities.audioMimeTypes[0] ?? "",
    audioBitsPerSecond: 192_000,
    timesliceMs: 1000,
  };
}

/**
 * Picks the first available device that is not already opened by an active source of the same kind,
 * falling back to undefined (browser default) if all devices are already open or none enumerated yet.
 */
export function pickNextUnopenedDeviceId(
  availableDevices: readonly DeviceOption[],
  activeSources: readonly SourceEntry[],
  kind: "camera" | "mic",
): string | undefined {
  const usedIds = new Set<string>();
  for (const entry of activeSources) {
    const state = entry.state$.value;
    if (state.ended) continue;
    if (kind === "camera" && state.kind === "camera" && state.deviceId) {
      usedIds.add(state.deviceId);
    } else if (kind === "mic" && state.kind === "mic" && state.deviceId) {
      usedIds.add(state.deviceId);
    }
  }
  const unused = availableDevices.find((d) => d.deviceId && !usedIds.has(d.deviceId));
  return unused?.deviceId;
}

export const INITIAL_TRANSPORT_STATE: TransportState = {
  status: "idle",
  sessionId: null,
  elapsedMs: 0,
  totalBytes: 0,
  activeStemCount: 0,
};

export function createRecorderStore(deps: RecorderStoreDeps): RecorderStore {
  const revokeUrl = deps.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const recordingDefaults = createRecordingDefaults(deps.capabilities);

  const sources$ = new BehaviorSubject<readonly SourceEntry[]>([]);
  const expandedIds$ = new BehaviorSubject<readonly string[]>([]);
  const allowMultipleExpanded$ = new BehaviorSubject<boolean>(false);
  const displayAudioPrefs$ = new BehaviorSubject<DisplayAudioPrefs>(DEFAULT_DISPLAY_AUDIO_PREFS);
  const outputFolder$ = new BehaviorSubject<DirectoryHandleLike | null>(null);
  const storageUsage$ = new BehaviorSubject<StorageUsageEstimate | null>(null);
  const transport$ = new BehaviorSubject<TransportState>(INITIAL_TRANSPORT_STATE);
  const outputs$ = new BehaviorSubject<readonly OutputFeedItem[]>([]);
  const notifications$ = new BehaviorSubject<readonly StatusNotification[]>([]);
  let nextNotificationId = 1;

  const armedCount$ = sources$.pipe(
    map((entries) => entries.filter((e) => e.state$.value.armed && !e.state$.value.ended).length),
    distinctUntilChanged(),
  );

  const cameraCount$ = sources$.pipe(
    map((entries) => entries.filter((e) => e.kind === "camera" && !e.state$.value.ended).length),
    distinctUntilChanged(),
  );

  const isRecordingOrPaused$ = transport$.pipe(
    map((t) => t.status === "recording" || t.status === "paused"),
    distinctUntilChanged(),
  );

  const latestNotification$ = notifications$.pipe(
    map((list) => list[0] ?? null),
    distinctUntilChanged(),
  );

  const revokeOutputItemUrls = (item: OutputFeedItem): void => {
    if (item.kind === "photo") {
      if (item.photo.objectUrl) revokeUrl(item.photo.objectUrl);
      return;
    }
    for (const stem of item.take.stems) {
      if (stem.objectUrl) revokeUrl(stem.objectUrl);
    }
  };

  const addSource = (entry: SourceEntry, options?: { readonly expand?: boolean }): void => {
    sources$.next([...sources$.value, entry]);
    if (options?.expand) {
      if (allowMultipleExpanded$.value) {
        expandedIds$.next([...expandedIds$.value.filter((x) => x !== entry.id), entry.id]);
      } else {
        expandedIds$.next([entry.id]);
      }
    }
  };

  const removeSource = (id: string): SourceEntry | null => {
    const target = sources$.value.find((entry) => entry.id === id) ?? null;
    if (!target) return null;
    sources$.next(sources$.value.filter((entry) => entry.id !== id));
    if (expandedIds$.value.includes(id)) {
      expandedIds$.next(expandedIds$.value.filter((x) => x !== id));
    }
    return target;
  };

  const moveSource = (id: string, direction: -1 | 1): void => {
    const list = sources$.value;
    const idx = list.findIndex((entry) => entry.id === id);
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const next = [...list];
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    sources$.next(next);
  };

  const updateSourceState = <T extends SourceState>(id: string, updater: (prev: T) => T): void => {
    const entry = sources$.value.find((e) => e.id === id);
    if (!entry) return;
    const prev = entry.state$.value as T;
    const next = updater(prev);
    if (next !== prev) {
      entry.state$.next(next);
      if (next.armed !== prev.armed || next.ended !== prev.ended) {
        sources$.next([...sources$.value]);
      }
    }
  };

  const toggleExpand = (id: string, multiOverride?: boolean): void => {
    const current = expandedIds$.value;
    const isExpanded = current.includes(id);
    const allowMulti = multiOverride ?? allowMultipleExpanded$.value;

    if (isExpanded) {
      expandedIds$.next(current.filter((x) => x !== id));
      return;
    }

    if (allowMulti) {
      expandedIds$.next([...current, id]);
    } else {
      expandedIds$.next([id]);
    }
  };

  const collapseAll = (): void => {
    if (expandedIds$.value.length > 0) {
      expandedIds$.next([]);
    }
  };

  const setAllowMultipleExpanded = (allow: boolean): void => {
    allowMultipleExpanded$.next(allow);
    if (!allow && expandedIds$.value.length > 1) {
      expandedIds$.next([expandedIds$.value[expandedIds$.value.length - 1]]);
    }
  };

  const setDisplayAudioPrefs = (patch: Partial<DisplayAudioPrefs>): void => {
    displayAudioPrefs$.next({ ...displayAudioPrefs$.value, ...patch });
  };

  const setOutputFolder = (folder: DirectoryHandleLike | null): void => {
    outputFolder$.next(folder);
  };

  const setStorageUsage = (usage: StorageUsageEstimate | null): void => {
    storageUsage$.next(usage);
  };

  const setTransport = (patch: Partial<TransportState>): void => {
    transport$.next({ ...transport$.value, ...patch });
  };

  const hydrateOutputs = (items: readonly OutputFeedItem[]): void => {
    outputs$.next(sortOutputFeedNewestFirst(items));
  };

  const addTake = (take: RecordedTake, createdAtMs?: number): void => {
    const item = createTakeFeedItem(take, createdAtMs);
    outputs$.next(sortOutputFeedNewestFirst([item, ...outputs$.value.filter((x) => x.id !== item.id)]));
  };

  const addPhoto = (photo: CapturedPhoto, createdAtMs?: number): void => {
    const item = createPhotoFeedItem(photo, createdAtMs);
    outputs$.next(sortOutputFeedNewestFirst([item, ...outputs$.value.filter((x) => x.id !== item.id)]));
  };

  const updatePhoto = (photoId: string, updater: (prev: CapturedPhoto) => CapturedPhoto): void => {
    let changed = false;
    const next = outputs$.value.map((item) => {
      if (item.kind !== "photo" || item.id !== photoId) return item;
      const updated = updater(item.photo);
      if (updated === item.photo) return item;
      changed = true;
      return { ...item, photo: updated };
    });
    if (changed) {
      outputs$.next(next);
    }
  };

  const removeOutput = (id: string): OutputFeedItem | null => {
    const target = outputs$.value.find((item) => item.id === id) ?? null;
    if (!target) return null;
    revokeOutputItemUrls(target);
    outputs$.next(outputs$.value.filter((item) => item.id !== id));
    return target;
  };

  const removeStemFromTake = (sessionId: string, stemId: string): { readonly removedStem: RecordedStem | null; readonly takeRemoved: boolean } => {
    const target = outputs$.value.find((item) => item.kind === "take" && item.id === sessionId);
    if (!target || target.kind !== "take") {
      return { removedStem: null, takeRemoved: false };
    }
    const stem = target.take.stems.find((s) => s.id === stemId) ?? null;
    if (!stem) {
      return { removedStem: null, takeRemoved: false };
    }
    if (stem.objectUrl) revokeUrl(stem.objectUrl);

    const remaining = target.take.stems.filter((s) => s.id !== stemId);
    if (remaining.length === 0) {
      outputs$.next(outputs$.value.filter((item) => item.id !== sessionId));
      return { removedStem: stem, takeRemoved: true };
    }

    const updatedTake: RecordedTake = {
      ...target.take,
      stems: remaining,
    };
    outputs$.next(outputs$.value.map((item) => (item.id === sessionId ? { ...target, take: updatedTake } : item)));
    return { removedStem: stem, takeRemoved: false };
  };

  const clearOutputs = (): readonly OutputFeedItem[] => {
    const prev = outputs$.value;
    for (const item of prev) {
      revokeOutputItemUrls(item);
    }
    outputs$.next([]);
    return prev;
  };

  const pushNotification = (notification: { readonly kind: "info" | "error"; readonly text: string }, nowMs = Date.now()): void => {
    const entry: StatusNotification = {
      id: nextNotificationId,
      kind: notification.kind,
      text: notification.text,
      timestampMs: nowMs,
    };
    nextNotificationId += 1;
    const next = [entry, ...notifications$.value];
    notifications$.next(next.length > MAX_NOTIFICATION_HISTORY ? next.slice(0, MAX_NOTIFICATION_HISTORY) : next);
  };

  const clearNotifications = (): void => {
    if (notifications$.value.length > 0) {
      notifications$.next([]);
    }
  };

  return {
    sources$,
    expandedIds$,
    allowMultipleExpanded$,
    displayAudioPrefs$,
    recordingDefaults,
    outputFolder$,
    storageUsage$,
    transport$,
    outputs$,
    notifications$,
    armedCount$,
    cameraCount$,
    isRecordingOrPaused$,
    latestNotification$,
    addSource,
    removeSource,
    moveSource,
    updateSourceState,
    toggleExpand,
    collapseAll,
    setAllowMultipleExpanded,
    setDisplayAudioPrefs,
    setOutputFolder,
    setStorageUsage,
    setTransport,
    hydrateOutputs,
    addTake,
    addPhoto,
    updatePhoto,
    removeOutput,
    removeStemFromTake,
    clearOutputs,
    pushNotification,
    clearNotifications,
  };
}
