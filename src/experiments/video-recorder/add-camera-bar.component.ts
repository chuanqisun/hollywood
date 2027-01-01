import { html } from "lit-html";
import { BehaviorSubject, combineLatest, map, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { FPS_PRESETS, RESOLUTION_PRESETS, type FpsPreset, type ResolutionPresetId, type VideoDeviceOption } from "./camera-types";
import "./add-camera-bar.component.css";

export interface AddCameraRequest {
  readonly deviceId: string;
  readonly resolutionPreset: ResolutionPresetId;
  readonly fpsPreset: FpsPreset;
  readonly requestPtz: boolean;
  readonly includeAudio: boolean;
}

export interface AddCameraBarProps {
  readonly devices$: Observable<readonly VideoDeviceOption[]>;
  readonly openDeviceIds$: Observable<ReadonlySet<string>>;
  readonly isBusy$: Observable<boolean>;
  readonly onUnlockRefresh: (requestPtz: boolean) => void;
  readonly onAddCamera: (request: AddCameraRequest) => void;
}

export const AddCameraBar = component((props: AddCameraBarProps) => {
  const selectedDeviceId$ = new BehaviorSubject<string>("");
  const resolutionPreset$ = new BehaviorSubject<ResolutionPresetId>("1080p");
  const fpsPreset$ = new BehaviorSubject<FpsPreset>("auto");
  const requestPtz$ = new BehaviorSubject<boolean>(false);
  const includeAudio$ = new BehaviorSubject<boolean>(false);

  const autoSelectDeviceEffect$ = combineLatest([props.devices$, props.openDeviceIds$]).pipe(
    tap(([devices, openIds]) => {
      if (devices.length === 0) {
        if (selectedDeviceId$.value !== "") selectedDeviceId$.next("");
        return;
      }
      const currentStillExists = devices.some((d) => d.deviceId === selectedDeviceId$.value);
      if (!currentStillExists || openIds.has(selectedDeviceId$.value)) {
        const nextUnopened = devices.find((d) => d.deviceId && !openIds.has(d.deviceId));
        const fallback = devices[0];
        const nextId = nextUnopened ? nextUnopened.deviceId : fallback.deviceId;
        if (nextId !== selectedDeviceId$.value) {
          selectedDeviceId$.next(nextId);
        }
      }
    }),
  );

  const deviceOptions$ = combineLatest([props.devices$, props.openDeviceIds$, selectedDeviceId$]).pipe(
    map(([devices, openIds, selectedId]) => {
      if (devices.length === 0) {
        return html`<option value="">No video devices found (click Unlock & Refresh)</option>`;
      }
      return devices.map((device) => {
        const isOpen = device.deviceId !== "" && openIds.has(device.deviceId);
        const suffix = isOpen ? " [open]" : "";
        return html` <option value=${device.deviceId} ?selected=${device.deviceId === selectedId}>${device.label}${suffix}</option> `;
      });
    }),
  );

  const handleAdd = (): void => {
    props.onAddCamera({
      deviceId: selectedDeviceId$.value,
      resolutionPreset: resolutionPreset$.value,
      fpsPreset: fpsPreset$.value,
      requestPtz: requestPtz$.value,
      includeAudio: includeAudio$.value,
    });
  };

  const template = html`
    <section class="add-camera-bar" aria-label="Add camera controls">
      <div class="bar-group">
        <label class="field">
          <span>Camera</span>
          <select
            class="device-select"
            ?disabled=${observe(props.isBusy$)}
            @change=${(e: Event) => selectedDeviceId$.next((e.target as HTMLSelectElement).value)}
          >
            ${observe(deviceOptions$)}
          </select>
        </label>

        <button
          type="button"
          ?disabled=${observe(props.isBusy$)}
          @click=${() => props.onUnlockRefresh(requestPtz$.value)}
          title="Request temporary camera permission to reveal device labels and refresh list"
        >
          Unlock &amp; Refresh Cameras
        </button>
      </div>

      <div class="bar-group">
        <label class="field">
          <span>Res</span>
          <select
            .value=${observe(resolutionPreset$)}
            ?disabled=${observe(props.isBusy$)}
            @change=${(e: Event) => resolutionPreset$.next((e.target as HTMLSelectElement).value as ResolutionPresetId)}
          >
            ${RESOLUTION_PRESETS.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
          </select>
        </label>

        <label class="field">
          <span>FPS</span>
          <select
            .value=${observe(fpsPreset$.pipe(map(String)))}
            ?disabled=${observe(props.isBusy$)}
            @change=${(e: Event) => {
              const raw = (e.target as HTMLSelectElement).value;
              fpsPreset$.next(raw === "auto" ? "auto" : (Number(raw) as FpsPreset));
            }}
          >
            ${FPS_PRESETS.map((p) => html`<option value=${String(p.value)}>${p.label}</option>`)}
          </select>
        </label>

        <label class="check-field" title="Includes pan: true, tilt: true, zoom: true in getUserMedia so Chromium prompts for camera PTZ permission">
          <input
            type="checkbox"
            .checked=${observe(requestPtz$)}
            ?disabled=${observe(props.isBusy$)}
            @change=${(e: Event) => requestPtz$.next((e.target as HTMLInputElement).checked)}
          />
          <span>Request PTZ (<code>panTiltZoom: true</code>)</span>
        </label>

        <label class="check-field" title="Video-only capture by default; enable to capture a paired audio track with this camera">
          <input
            type="checkbox"
            .checked=${observe(includeAudio$)}
            ?disabled=${observe(props.isBusy$)}
            @change=${(e: Event) => includeAudio$.next((e.target as HTMLInputElement).checked)}
          />
          <span>Include paired audio</span>
        </label>

        <button type="button" class="add-btn" ?disabled=${observe(props.isBusy$)} @click=${handleAdd}>+ Open Camera</button>
      </div>
    </section>
  `;

  return withEffect(template, autoSelectDeviceEffect$);
});
