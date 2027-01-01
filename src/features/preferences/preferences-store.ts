import { BehaviorSubject, map, type Observable } from "rxjs";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import type { SourceKind } from "../../shared/media-types";
import { select } from "../../shared/rx";
import { buildDeviceProfileKey, findMatchingDeviceProfile, type DeviceIdentity, type StoredDeviceProfile } from "./device-key";
import { createIdbKeyValueStore, type KeyValueStore } from "./kv-store";
import {
  computeCameraDeviceDiff,
  computeMicDeviceDiff,
  computeSparsePatch,
  createFactoryDefaults,
  isEmptyObject,
  resolveAppPreferences,
  resolveCameraDevicePrefs,
  resolveMicDevicePrefs,
  resolveTypePrefs,
  type AppPreferences,
  type CameraDeviceOverride,
  type CameraTypePrefs,
  type DisplayAudioPrefs,
  type FactoryDefaults,
  type MicDeviceOverride,
  type MicTypePrefs,
  type ResolvedCameraPrefs,
  type ResolvedMicPrefs,
  type ScreenTypePrefs,
  type SourceTypePrefsMap,
  type SystemAudioTypePrefs,
} from "./preferences";

const KEY_APP = "prefs:app";
const PREFIX_TYPE = "prefs:type:";
const DEVICE_PREFIX = { camera: "prefs:device:camera:", mic: "prefs:device:mic:" } as const;
const ALL_SOURCE_KINDS: readonly SourceKind[] = ["camera", "screen", "mic", "system-audio"];

export interface DeviceProfileSummary {
  readonly kind: "camera" | "mic";
  readonly key: string;
  readonly label: string;
  readonly customLabel?: string;
  readonly updatedAtMs: number;
}

export interface PreferencesSnapshot {
  readonly app: AppPreferences;
  readonly types: SourceTypePrefsMap;
  readonly customizedTypes: ReadonlySet<SourceKind>;
  readonly cameraDevices: ReadonlyMap<string, StoredDeviceProfile<CameraDeviceOverride>>;
  readonly micDevices: ReadonlyMap<string, StoredDeviceProfile<MicDeviceOverride>>;
}

export interface PreferencesStore {
  readonly ready: Promise<void>;
  readonly factory: FactoryDefaults;
  readonly snapshot$: BehaviorSubject<PreferencesSnapshot>;
  readonly app$: Observable<AppPreferences>;
  readonly allowMultipleExpanded$: Observable<boolean>;
  readonly displayAudio$: Observable<DisplayAudioPrefs>;
  readonly deviceProfiles$: Observable<readonly DeviceProfileSummary[]>;

  flush(): Promise<void>;
  updateApp(patch: Partial<AppPreferences>): void;
  updateDisplayAudio(patch: Partial<DisplayAudioPrefs>): void;
  getTypePrefs<K extends SourceKind>(kind: K): SourceTypePrefsMap[K];
  hasTypeOverride(kind: SourceKind): boolean;
  updateTypePrefs<K extends SourceKind>(kind: K, patch: Partial<SourceTypePrefsMap[K]>): void;
  resetTypePrefs(kind: SourceKind): void;

  resolveCamera(identity: DeviceIdentity): ResolvedCameraPrefs;
  saveCameraDevicePatch(identity: DeviceIdentity, patch: CameraDeviceOverride): void;
  promoteCameraToDefault(identity: DeviceIdentity, typePrefs: CameraTypePrefs): void;
  resetCameraDevice(identity: DeviceIdentity): void;
  deleteDeviceProfile(kind: "camera" | "mic", key: string): void;

  resolveMic(identity: DeviceIdentity): ResolvedMicPrefs;
  saveMicDevicePatch(identity: DeviceIdentity, patch: MicDeviceOverride): void;
  promoteMicToDefault(identity: DeviceIdentity, typePrefs: MicTypePrefs): void;
  resetMicDevice(identity: DeviceIdentity): void;

  resolveScreen(): ScreenTypePrefs;
  saveScreenPatch(patch: Partial<ScreenTypePrefs>): void;
  resetScreen(): void;

  resolveSystemAudio(): SystemAudioTypePrefs;
  saveSystemAudioPatch(patch: Partial<SystemAudioTypePrefs>): void;
  resetSystemAudio(): void;

  resetAll(): Promise<void>;
}

export function createPreferencesStore(options: {
  readonly capabilities: EnvironmentCapabilities;
  readonly kv?: KeyValueStore;
  readonly now?: () => number;
}): PreferencesStore {
  const kv = options.kv ?? createIdbKeyValueStore();
  const now = options.now ?? (() => Date.now());
  const factory = createFactoryDefaults(options.capabilities);

  let appOverride: Partial<AppPreferences> = {};
  const typeOverrides: Partial<{ [K in SourceKind]: Partial<SourceTypePrefsMap[K]> }> = {};
  const deviceMaps = {
    camera: new Map<string, StoredDeviceProfile<CameraDeviceOverride>>(),
    mic: new Map<string, StoredDeviceProfile<MicDeviceOverride>>(),
  };

  const buildSnapshot = (): PreferencesSnapshot => {
    const customizedTypes = new Set<SourceKind>();
    for (const k of ALL_SOURCE_KINDS) if (!isEmptyObject(typeOverrides[k])) customizedTypes.add(k);
    return {
      app: resolveAppPreferences(appOverride),
      types: {
        camera: resolveTypePrefs("camera", factory, typeOverrides.camera, options.capabilities),
        screen: resolveTypePrefs("screen", factory, typeOverrides.screen, options.capabilities),
        mic: resolveTypePrefs("mic", factory, typeOverrides.mic, options.capabilities),
        "system-audio": resolveTypePrefs("system-audio", factory, typeOverrides["system-audio"], options.capabilities),
      },
      customizedTypes,
      cameraDevices: new Map(deviceMaps.camera),
      micDevices: new Map(deviceMaps.mic),
    };
  };

  const snapshot$ = new BehaviorSubject<PreferencesSnapshot>(buildSnapshot());
  const emit = () => snapshot$.next(buildSnapshot());

  // Per-key serialized writes (starts immediately when idle so KV updates without extra microtask lag)
  const writeChains = new Map<string, Promise<void>>();
  const persistKey = (key: string, value: unknown | undefined): Promise<void> => {
    const run = () => (value === undefined ? kv.del(key) : kv.set(key, value));
    const prev = writeChains.get(key);
    const next = (prev ? prev.catch(() => {}).then(run) : run()).catch(() => {});
    writeChains.set(key, next);
    void next.finally(() => {
      if (writeChains.get(key) === next) writeChains.delete(key);
    });
    return next;
  };

  const ready = (async () => {
    try {
      for (const [key, val] of await kv.entries()) {
        if (!val || typeof val !== "object") continue;
        if (key === KEY_APP) {
          appOverride = val as Partial<AppPreferences>;
        } else if (key.startsWith(PREFIX_TYPE)) {
          const kind = key.slice(PREFIX_TYPE.length) as SourceKind;
          if (ALL_SOURCE_KINDS.includes(kind)) typeOverrides[kind] = val as Partial<SourceTypePrefsMap[typeof kind]>;
        } else if (key.startsWith(DEVICE_PREFIX.camera)) {
          const p = val as StoredDeviceProfile<CameraDeviceOverride>;
          if (p.key && p.override) deviceMaps.camera.set(p.key, p);
        } else if (key.startsWith(DEVICE_PREFIX.mic)) {
          const p = val as StoredDeviceProfile<MicDeviceOverride>;
          if (p.key && p.override) deviceMaps.mic.set(p.key, p);
        }
      }
      emit();
    } catch {
      // Non-fatal
    }
  })();

  const app$ = select(snapshot$, (s) => s.app);
  const allowMultipleExpanded$ = select(app$, (a) => a.allowMultipleExpanded);
  const displayAudio$ = select(
    app$,
    (a) => a.displayAudio,
    (a, b) => a.restrictOwnAudio === b.restrictOwnAudio && a.suppressLocalAudioPlayback === b.suppressLocalAudioPlayback,
  );
  const deviceProfiles$ = snapshot$.pipe(
    map((s): readonly DeviceProfileSummary[] => {
      const toSummary = (kind: "camera" | "mic", mapRef: ReadonlyMap<string, StoredDeviceProfile<{ readonly customLabel?: string }>>) =>
        Array.from(mapRef.values(), (p) => ({ kind, key: p.key, label: p.label || p.key, customLabel: p.override.customLabel, updatedAtMs: p.updatedAtMs }));
      return [...toSummary("camera", s.cameraDevices), ...toSummary("mic", s.micDevices)].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    }),
  );

  const updateApp = (patch: Partial<AppPreferences>): void => {
    const cur = snapshot$.value.app;
    const merged: AppPreferences = { ...cur, ...patch, displayAudio: { ...cur.displayAudio, ...patch.displayAudio } };
    appOverride = computeSparsePatch(factory.app, merged);
    emit();
    void persistKey(KEY_APP, isEmptyObject(appOverride) ? undefined : appOverride);
  };

  const getTypePrefs = <K extends SourceKind>(kind: K): SourceTypePrefsMap[K] => snapshot$.value.types[kind];

  const updateTypePrefs = <K extends SourceKind>(kind: K, patch: Partial<SourceTypePrefsMap[K]>): void => {
    const cur = getTypePrefs(kind);
    const merged =
      kind === "mic" && (patch as Partial<MicTypePrefs>).dsp
        ? { ...cur, ...patch, dsp: { ...(cur as MicTypePrefs).dsp, ...(patch as Partial<MicTypePrefs>).dsp } }
        : { ...cur, ...patch };
    const sparse = computeSparsePatch(factory.types[kind], merged as Partial<SourceTypePrefsMap[K]>);
    if (isEmptyObject(sparse)) delete typeOverrides[kind];
    else typeOverrides[kind] = sparse;
    emit();
    void persistKey(`${PREFIX_TYPE}${kind}`, isEmptyObject(sparse) ? undefined : sparse);
  };

  const resetTypePrefs = (kind: SourceKind): void => {
    if (!typeOverrides[kind]) return;
    delete typeOverrides[kind];
    emit();
    void persistKey(`${PREFIX_TYPE}${kind}`, undefined);
  };

  function saveDevice<T extends object>(
    kind: "camera" | "mic",
    identity: DeviceIdentity,
    mergeOverride: (existing: T) => T,
    computeDiff: (merged: T) => T,
  ): void {
    const key = buildDeviceProfileKey(identity);
    if (!key) return;
    const mapRef = deviceMaps[kind] as Map<string, StoredDeviceProfile<T>>;
    // Strictly look up THIS device's own key so identical dual hardware never clobber each other
    const existing = mapRef.get(key);
    const sparse = computeDiff(mergeOverride((existing?.override ?? {}) as T));

    if (isEmptyObject(sparse)) {
      if (mapRef.delete(key)) {
        emit();
        void persistKey(`${DEVICE_PREFIX[kind]}${key}`, undefined);
      }
      return;
    }

    const profile: StoredDeviceProfile<T> = {
      key,
      deviceId: identity.deviceId ?? existing?.deviceId ?? "",
      label: identity.label || existing?.label || "",
      updatedAtMs: now(),
      override: sparse,
    };
    mapRef.set(key, profile);
    emit();
    void persistKey(`${DEVICE_PREFIX[kind]}${key}`, profile);
  }

  function promoteDevice<K extends "camera" | "mic", T extends object>(
    kind: K,
    identity: DeviceIdentity,
    typePrefs: SourceTypePrefsMap[K],
    computeDiff: (existing: T) => T,
  ): void {
    updateTypePrefs(kind, typePrefs);
    const mapRef = deviceMaps[kind] as Map<string, StoredDeviceProfile<T>>;
    const existing = findMatchingDeviceProfile(mapRef, identity);
    if (!existing) return;

    const sparse = computeDiff(existing.override);
    if (isEmptyObject(sparse)) {
      mapRef.delete(existing.key);
      emit();
      void persistKey(`${DEVICE_PREFIX[kind]}${existing.key}`, undefined);
    } else {
      const updated: StoredDeviceProfile<T> = { ...existing, override: sparse, updatedAtMs: now() };
      mapRef.set(existing.key, updated);
      emit();
      void persistKey(`${DEVICE_PREFIX[kind]}${existing.key}`, updated);
    }
  }

  function resetDevice(kind: "camera" | "mic", identity: DeviceIdentity): void {
    const mapRef = deviceMaps[kind] as Map<string, StoredDeviceProfile<object>>;
    const matched = findMatchingDeviceProfile(mapRef, identity);
    const key = matched?.key ?? buildDeviceProfileKey(identity);
    if (!key || !mapRef.delete(key)) return;
    emit();
    void persistKey(`${DEVICE_PREFIX[kind]}${key}`, undefined);
  }

  return {
    ready,
    factory,
    snapshot$,
    app$,
    allowMultipleExpanded$,
    displayAudio$,
    deviceProfiles$,
    flush: async () => {
      await Promise.all(writeChains.values());
    },
    updateApp,
    updateDisplayAudio: (patch) => updateApp({ displayAudio: { ...snapshot$.value.app.displayAudio, ...patch } }),
    getTypePrefs,
    hasTypeOverride: (kind) => snapshot$.value.customizedTypes.has(kind),
    updateTypePrefs,
    resetTypePrefs,

    resolveCamera: (identity) =>
      resolveCameraDevicePrefs(snapshot$.value.types.camera, findMatchingDeviceProfile(deviceMaps.camera, identity)?.override, options.capabilities),
    saveCameraDevicePatch: (identity, patch) =>
      saveDevice<CameraDeviceOverride>(
        "camera",
        identity,
        (existing) => ({
          ...existing,
          ...patch,
          controls: patch.controls ? (isEmptyObject(patch.controls) ? undefined : { ...existing.controls, ...patch.controls }) : existing.controls,
          photoSettings: patch.photoSettings ? { ...existing.photoSettings, ...patch.photoSettings } : existing.photoSettings,
          customLabel: patch.customLabel !== undefined && patch.customLabel.trim() === "" ? undefined : (patch.customLabel ?? existing.customLabel),
        }),
        (merged) => computeCameraDeviceDiff(snapshot$.value.types.camera, merged),
      ),
    promoteCameraToDefault: (identity, typePrefs) =>
      promoteDevice("camera", identity, typePrefs, (existing: CameraDeviceOverride) => computeCameraDeviceDiff(snapshot$.value.types.camera, existing)),
    resetCameraDevice: (identity) => resetDevice("camera", identity),

    resolveMic: (identity) =>
      resolveMicDevicePrefs(snapshot$.value.types.mic, findMatchingDeviceProfile(deviceMaps.mic, identity)?.override, options.capabilities),
    saveMicDevicePatch: (identity, patch) =>
      saveDevice<MicDeviceOverride>(
        "mic",
        identity,
        (existing) => ({
          ...existing,
          ...patch,
          dsp: patch.dsp ? { ...existing.dsp, ...patch.dsp } : existing.dsp,
          customLabel: patch.customLabel !== undefined && patch.customLabel.trim() === "" ? undefined : (patch.customLabel ?? existing.customLabel),
        }),
        (merged) => computeMicDeviceDiff(snapshot$.value.types.mic, merged),
      ),
    promoteMicToDefault: (identity, typePrefs) =>
      promoteDevice("mic", identity, typePrefs, (existing: MicDeviceOverride) => computeMicDeviceDiff(snapshot$.value.types.mic, existing)),
    resetMicDevice: (identity) => resetDevice("mic", identity),

    deleteDeviceProfile(kind, key) {
      if (!deviceMaps[kind].delete(key)) return;
      emit();
      void persistKey(`${DEVICE_PREFIX[kind]}${key}`, undefined);
    },

    resolveScreen: () => snapshot$.value.types.screen,
    saveScreenPatch: (patch) => updateTypePrefs("screen", patch),
    resetScreen: () => resetTypePrefs("screen"),

    resolveSystemAudio: () => snapshot$.value.types["system-audio"],
    saveSystemAudioPatch: (patch) => updateTypePrefs("system-audio", patch),
    resetSystemAudio: () => resetTypePrefs("system-audio"),

    async resetAll() {
      const keysToDelete: string[] = [KEY_APP];
      for (const kind of ALL_SOURCE_KINDS) {
        keysToDelete.push(`${PREFIX_TYPE}${kind}`);
        delete typeOverrides[kind];
      }
      for (const key of deviceMaps.camera.keys()) keysToDelete.push(`${DEVICE_PREFIX.camera}${key}`);
      for (const key of deviceMaps.mic.keys()) keysToDelete.push(`${DEVICE_PREFIX.mic}${key}`);
      appOverride = {};
      deviceMaps.camera.clear();
      deviceMaps.mic.clear();
      emit();
      await Promise.all(keysToDelete.map((k) => persistKey(k, undefined)));
    },
  };
}
