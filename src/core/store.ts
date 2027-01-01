import { BehaviorSubject, distinctUntilChanged, map, type Observable } from "rxjs";
import type {
  CapturedPhoto,
  DeviceOption,
  DirectoryHandleLike,
  EnvironmentCapabilities,
  RecordedTake,
  RecordingDefaults,
  SourceEntry,
  SourceState,
  TransportState,
} from "./types";

export interface RecorderStoreDeps {
  readonly capabilities: EnvironmentCapabilities;
  readonly revokeObjectUrl?: (url: string) => void;
}

export interface StatusBanner {
  readonly kind: "info" | "error";
  readonly text: string;
}

export interface RecorderStore {
  readonly sources$: BehaviorSubject<readonly SourceEntry[]>;
  readonly expandedIds$: BehaviorSubject<readonly string[]>;
  readonly allowMultipleExpanded$: BehaviorSubject<boolean>;
  readonly recordingDefaults: RecordingDefaults;
  readonly outputFolder$: BehaviorSubject<DirectoryHandleLike | null>;
  readonly transport$: BehaviorSubject<TransportState>;
  readonly takes$: BehaviorSubject<readonly RecordedTake[]>;
  readonly photos$: BehaviorSubject<readonly CapturedPhoto[]>;
  readonly banner$: BehaviorSubject<StatusBanner | null>;

  // Derived observables
  readonly armedCount$: Observable<number>;
  readonly cameraCount$: Observable<number>;
  readonly isRecordingOrPaused$: Observable<boolean>;

  // Actions
  addSource(entry: SourceEntry, options?: { readonly expand?: boolean }): void;
  removeSource(id: string): SourceEntry | null;
  moveSource(id: string, direction: -1 | 1): void;
  updateSourceState<T extends SourceState>(id: string, updater: (prev: T) => T): void;
  toggleExpand(id: string, multiOverride?: boolean): void;
  collapseAll(): void;
  setAllowMultipleExpanded(allow: boolean): void;
  setOutputFolder(folder: DirectoryHandleLike | null): void;
  setTransport(patch: Partial<TransportState>): void;
  addTake(take: RecordedTake): void;
  removeTake(sessionId: string): void;
  clearTakes(): void;
  addPhoto(photo: CapturedPhoto): void;
  removePhoto(photoId: string): void;
  clearPhotos(): void;
  setBanner(banner: StatusBanner | null): void;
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
  const outputFolder$ = new BehaviorSubject<DirectoryHandleLike | null>(null);
  const transport$ = new BehaviorSubject<TransportState>(INITIAL_TRANSPORT_STATE);
  const takes$ = new BehaviorSubject<readonly RecordedTake[]>([]);
  const photos$ = new BehaviorSubject<readonly CapturedPhoto[]>([]);
  const banner$ = new BehaviorSubject<StatusBanner | null>(null);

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

  const setOutputFolder = (folder: DirectoryHandleLike | null): void => {
    outputFolder$.next(folder);
  };

  const setTransport = (patch: Partial<TransportState>): void => {
    transport$.next({ ...transport$.value, ...patch });
  };

  const addTake = (take: RecordedTake): void => {
    takes$.next([take, ...takes$.value]);
  };

  const removeTake = (sessionId: string): void => {
    const target = takes$.value.find((t) => t.sessionId === sessionId);
    if (!target) return;
    for (const stem of target.stems) {
      if (stem.objectUrl) revokeUrl(stem.objectUrl);
    }
    takes$.next(takes$.value.filter((t) => t.sessionId !== sessionId));
  };

  const clearTakes = (): void => {
    for (const take of takes$.value) {
      for (const stem of take.stems) {
        if (stem.objectUrl) revokeUrl(stem.objectUrl);
      }
    }
    takes$.next([]);
  };

  const addPhoto = (photo: CapturedPhoto): void => {
    photos$.next([photo, ...photos$.value]);
  };

  const removePhoto = (photoId: string): void => {
    const target = photos$.value.find((p) => p.id === photoId);
    if (!target) return;
    revokeUrl(target.objectUrl);
    photos$.next(photos$.value.filter((p) => p.id !== photoId));
  };

  const clearPhotos = (): void => {
    for (const photo of photos$.value) {
      revokeUrl(photo.objectUrl);
    }
    photos$.next([]);
  };

  const setBanner = (banner: StatusBanner | null): void => {
    banner$.next(banner);
  };

  return {
    sources$,
    expandedIds$,
    allowMultipleExpanded$,
    recordingDefaults,
    outputFolder$,
    transport$,
    takes$,
    photos$,
    banner$,
    armedCount$,
    cameraCount$,
    isRecordingOrPaused$,
    addSource,
    removeSource,
    moveSource,
    updateSourceState,
    toggleExpand,
    collapseAll,
    setAllowMultipleExpanded,
    setOutputFolder,
    setTransport,
    addTake,
    removeTake,
    clearTakes,
    addPhoto,
    removePhoto,
    clearPhotos,
    setBanner,
  };
}
