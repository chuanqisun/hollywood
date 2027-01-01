import { html, render } from "lit-html";
import { BehaviorSubject, fromEvent, Observable, tap } from "rxjs";
import { registerSW } from "virtual:pwa-register";
import { createDeviceManager, pickNextUnopenedDevice } from "./features/devices/device-manager";
import { createNotificationBus } from "./features/notifications/notification-bus";
import { NotificationsBar } from "./features/notifications/notifications-bar.component";
import { createBrowserVaultStorage } from "./features/outputs/opfs-storage";
import { createOutputsController } from "./features/outputs/outputs-controller";
import { OutputsPanel } from "./features/outputs/outputs-panel.component";
import { createIdbKeyValueStore } from "./features/preferences/kv-store";
import { createPreferencesStore } from "./features/preferences/preferences-store";
import { createPwaUpdater } from "./features/pwa/pwa-updater";
import { createRecordingSession } from "./features/recording/recording-session";
import { SettingsDialog } from "./features/recording/settings-dialog.component";
import { createBrowserStemRecorderFactory } from "./features/recording/stem-recorder-factory";
import { TopBar } from "./features/recording/top-bar.component";
import { createAudioEngine } from "./features/sources/audio/audio-engine";
import { openMicSource } from "./features/sources/audio/audio-source";
import { openCameraSource } from "./features/sources/camera/camera-source";
import { openScreenSource } from "./features/sources/screen/screen-source";
import { captureVideoBlobThumbnail } from "./features/sources/shared/canvas-capture";
import { SourceList } from "./features/sources/source-list.component";
import type { AudioSourceHandle, CameraSourceHandle, ScreenSourceHandle, SourceHandle } from "./features/sources/types";
import { probeEnvironmentCapabilities } from "./shared/capabilities";
import { formatError, isAbortError, isEditableTarget } from "./shared/format";
import { select } from "./shared/rx";
import { component, withEffect } from "./ui-kit";
import "./style.css";
import "./app.component.css";

const MENU_DIALOG_ID = "app-menu-dialog";

if (typeof HTMLButtonElement !== "undefined" && !("commandForElement" in HTMLButtonElement.prototype)) {
  void import("invokers-polyfill");
}

const AppComponent = component(() => {
  const capabilities = probeEnvironmentCapabilities();
  const kv = createIdbKeyValueStore();
  const preferences = createPreferencesStore({ capabilities, kv });
  const notifications = createNotificationBus();
  const devices = createDeviceManager({ onInfo: notifications.info, onError: notifications.error });
  const audioEngine = createAudioEngine();
  const outputs = createOutputsController({ vaultPromise: createBrowserVaultStorage(), kv, notifications });
  const pwa = createPwaUpdater({ registrar: registerSW });

  const sources$ = new BehaviorSubject<readonly SourceHandle[]>([]);
  const notifySources = () => sources$.next([...sources$.value]);
  const addSource = (source: SourceHandle) => sources$.next([...sources$.value, source]);

  const armedCount$ = select(sources$, (list) => list.filter((s) => s.state$.value.armed && !s.state$.value.ended).length);
  const cameraCount$ = select(sources$, (list) => list.filter((s) => s.kind === "camera" && !s.state$.value.ended).length);

  const session = createRecordingSession({
    factory: createBrowserStemRecorderFactory(audioEngine),
    outputs,
    notifications,
    getSources: () => sources$.value,
    captureVideoBlobThumbnail,
  });

  const onTrackEnded = (sourceId: string) => void session.finishSourceEarly(sourceId);

  const moveSource = (id: string, dir: -1 | 1) => {
    const list = sources$.value;
    const idx = list.findIndex((s) => s.id === id);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= list.length) return;
    const next = [...list];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    sources$.next(next);
  };

  const removeSource = async (id: string) => {
    await session.finishSourceEarly(id);
    const target = sources$.value.find((s) => s.id === id);
    if (!target) return;
    sources$.next(sources$.value.filter((s) => s.id !== id));
    target.dispose();
  };

  const openedIds = (kind: "camera" | "mic") =>
    new Set(sources$.value.flatMap((s) => (!s.state$.value.ended && s.state$.value.kind === kind && s.state$.value.deviceId ? [s.state$.value.deviceId] : [])));

  const addCamera = async () => {
    try {
      await preferences.ready;
      const next = pickNextUnopenedDevice(devices.inventory$.value.cameras, openedIds("camera"));
      const cam = await openCameraSource({
        deviceId: next?.deviceId,
        fallbackLabel: next?.label,
        preferences,
        onTrackEnded,
        onDeviceChanged: () => void devices.refresh(false),
        onArmOrEndChanged: notifySources,
      });
      addSource(cam);
      notifications.info(`Added camera: ${cam.state$.value.label}`);
      void devices.refresh(false);
    } catch (err) {
      notifications.error(`Camera error: ${formatError(err)}`);
    }
  };

  const addScreen = async () => {
    try {
      await preferences.ready;
      const { screen, audio } = await openScreenSource({
        audioEngine,
        preferences,
        onTrackEnded,
        onArmOrEndChanged: notifySources,
        onError: notifications.error,
      });
      addSource(screen);
      if (audio) addSource(audio);
      notifications.info(audio ? `Added screen (${screen.state$.value.label}) + audio` : `Added screen: ${screen.state$.value.label}`);
    } catch (err) {
      if (!isAbortError(err)) notifications.error(`Screen capture error: ${formatError(err)}`);
    }
  };

  const addMic = async () => {
    try {
      await preferences.ready;
      const next = pickNextUnopenedDevice(devices.inventory$.value.mics, openedIds("mic"));
      const mic = await openMicSource({
        deviceId: next?.deviceId,
        fallbackLabel: next?.label,
        audioEngine,
        preferences,
        onTrackEnded,
        onDeviceChanged: () => void devices.refresh(false),
        onArmOrEndChanged: notifySources,
      });
      addSource(mic);
      notifications.info(`Added microphone: ${mic.state$.value.label}`);
      void devices.refresh(false);
    } catch (err) {
      notifications.error(`Microphone error: ${formatError(err)}`);
    }
  };

  const snapSource = async (source: CameraSourceHandle | ScreenSourceHandle, videoEl: HTMLVideoElement | null) => {
    try {
      outputs.stagePhoto(await source.capturePhoto(videoEl));
    } catch (err) {
      notifications.error(`Snap failed: ${formatError(err)}`);
    }
  };

  const snapAllCameras = async () => {
    const cams = sources$.value.filter((s): s is CameraSourceHandle => s.kind === "camera" && !s.state$.value.ended);
    await Promise.all(cams.map((cam) => snapSource(cam, null)));
  };

  const recaptureScreen = async (screen: ScreenSourceHandle) => {
    try {
      const splitAudio = await screen.recapture();
      if (splitAudio) addSource(splitAudio);
    } catch (err) {
      if (!isAbortError(err)) notifications.error(`Screen re-pick failed: ${formatError(err)}`);
    }
  };

  const recaptureSystemAudio = async (audio: AudioSourceHandle) => {
    try {
      await audio.recaptureSystemAudio();
    } catch (err) {
      if (!isAbortError(err)) notifications.error(`Audio re-pick failed: ${formatError(err)}`);
    }
  };

  const resetAllPreferences = async () => {
    await preferences.resetAll();
    await Promise.all(sources$.value.map((s) => Promise.resolve(s.resetToDefaults())));
    notifications.info("Reset all preferences to smart defaults.");
  };

  const initEffect$ = new Observable<void>(() => {
    void devices.refresh(false);
    void outputs.hydrate();
    return pwa.init();
  });

  const keyboardEffect$ = fromEvent<KeyboardEvent>(window, "keydown").pipe(
    tap((event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target) || document.querySelector("dialog[open]")) return;
      if (event.code === "Space" && (session.transport$.value.status !== "idle" || sources$.value.some((s) => s.state$.value.armed && !s.state$.value.ended))) {
        event.preventDefault();
        void session.toggleRecord(sources$.value);
      } else if ((event.key === "p" || event.key === "P") && sources$.value.some((s) => s.kind === "camera" && !s.state$.value.ended)) {
        event.preventDefault();
        void snapAllCameras();
      }
    }),
  );

  const cleanupEffect$ = new Observable<void>(() => {
    const onUnload = () => outputs.dispose();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      for (const s of sources$.value) s.dispose();
      outputs.dispose();
      audioEngine.dispose();
    };
  });

  const template = html`
    <div class="app-component">
      ${TopBar({
        capabilities,
        session,
        pwa,
        armedCount$,
        cameraCount$,
        menuDialogId: MENU_DIALOG_ID,
        onAddCamera: () => void addCamera(),
        onAddScreen: () => void addScreen(),
        onAddMic: () => void addMic(),
        onRecordToggle: () => void session.toggleRecord(sources$.value),
        onSnapAll: () => void snapAllCameras(),
      })}
      ${SettingsDialog({
        dialogId: MENU_DIALOG_ID,
        capabilities,
        preferences,
        devices,
        outputs,
        onResetAllPreferences: () => void resetAllPreferences(),
      })}

      <main class="main-scroll">
        ${SourceList({
          sources$,
          allowMultipleExpanded$: preferences.allowMultipleExpanded$,
          isRecordingOrPaused$: session.isRecordingOrPaused$,
          audioEngine,
          capabilities,
          devices,
          onMoveSource: moveSource,
          onRemoveSource: (id) => void removeSource(id),
          onSnapSource: (source, videoEl) => void snapSource(source, videoEl),
          onRecaptureScreen: (screen) => void recaptureScreen(screen),
          onRecaptureSystemAudio: (audio) => void recaptureSystemAudio(audio),
        })}
        ${OutputsPanel({ outputs, canBatchExport: capabilities.showDirectoryPicker })}
      </main>

      ${NotificationsBar({ bus: notifications })}
    </div>
  `;

  return withEffect(template, initEffect$, devices.deviceChanges$, session.timerEffect$, keyboardEffect$, cleanupEffect$);
});

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
