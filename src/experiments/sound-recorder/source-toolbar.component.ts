import { html, nothing } from "lit-html";
import { BehaviorSubject, combineLatest, map, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { DEFAULT_DISPLAY_OPTIONS } from "./audio-constraints";
import { formatDeviceLabel } from "./device-manager";
import "./source-toolbar.component.css";
import type { DeviceInventory, DisplayCaptureOptions, SelfBrowserSurfaceOption, SystemAudioOption, WindowAudioOption } from "./types";

export interface SourceToolbarProps {
  readonly devices$: Observable<DeviceInventory>;
  readonly getDisplayMediaSupported: boolean;
  readonly addError$: Observable<string | null>;
  readonly busy$: Observable<boolean>;
  readonly onAddMic: (deviceId: string, deviceLabelHint: string) => void;
  readonly onAddDisplay: (options: DisplayCaptureOptions) => void;
  readonly onUnlockDevices: () => void;
}

export const SourceToolbarComponent = component((props: SourceToolbarProps) => {
  const selectedDeviceId$ = new BehaviorSubject<string>("");
  const displayOptions$ = new BehaviorSubject<DisplayCaptureOptions>({ ...DEFAULT_DISPLAY_OPTIONS });
  const latestInputs$ = new BehaviorSubject<readonly MediaDeviceInfo[]>([]);

  const syncInputsEffect$ = props.devices$.pipe(
    tap((inv) => {
      latestInputs$.next(inv.audioInputs);
      const current = selectedDeviceId$.value;
      if (current && !inv.audioInputs.some((d) => d.deviceId === current)) {
        selectedDeviceId$.next("");
      }
    }),
  );

  const micOptionsView$ = combineLatest([props.devices$, selectedDeviceId$]).pipe(
    map(
      ([inv, selectedId]) => html`
        <option value="" ?selected=${selectedId === ""}>Default Microphone (System Default)</option>
        ${inv.audioInputs.map(
          (device, idx) => html`
            <option value=${device.deviceId} ?selected=${selectedId === device.deviceId}>${formatDeviceLabel(device, idx, "Microphone")}</option>
          `,
        )}
      `,
    ),
  );

  const unlockPrompt$ = props.devices$.pipe(
    map((inv) =>
      inv.permissionUnlocked ? nothing : html`<button type="button" class="btn-subtle" @click=${props.onUnlockDevices}>Unlock Device Labels</button>`,
    ),
  );

  const errorBanner$ = props.addError$.pipe(map((err) => (err ? html`<div class="toolbar-error" role="alert">${err}</div>` : nothing)));

  const patchDisplayOption = <K extends keyof DisplayCaptureOptions>(key: K, value: DisplayCaptureOptions[K]) => {
    displayOptions$.next({ ...displayOptions$.value, [key]: value });
  };

  const handleAddMic = () => {
    const deviceId = selectedDeviceId$.value;
    const match = latestInputs$.value.find((d) => d.deviceId === deviceId);
    const labelHint = match?.label || (deviceId ? `Microphone (${deviceId.slice(0, 8)})` : "Default Microphone");
    props.onAddMic(deviceId, labelHint);
  };

  const template = html`
    <section class="source-toolbar">
      <div class="toolbar-row">
        <div class="toolbar-group mic-group">
          <label for="mic-device-select">Input Device</label>
          <select id="mic-device-select" @change=${(e: Event) => selectedDeviceId$.next((e.target as HTMLSelectElement).value)}>
            ${observe(micOptionsView$)}
          </select>
          <button type="button" class="btn-primary" ?disabled=${observe(props.busy$)} @click=${handleAddMic}>+ Add Mic</button>
          ${observe(unlockPrompt$)}
        </div>

        <div class="toolbar-group display-group">
          <button
            type="button"
            class="btn-accent"
            ?disabled=${observe(props.busy$.pipe(map((b) => b || !props.getDisplayMediaSupported)))}
            @click=${() => props.onAddDisplay(displayOptions$.value)}
          >
            + Capture System / App / Tab Audio
          </button>

          <details class="display-options-details">
            <summary>Picker Options</summary>
            <div class="display-options-grid">
              <label>
                <span>systemAudio</span>
                <select
                  .value=${observe(displayOptions$.pipe(map((o) => o.systemAudio)))}
                  @change=${(e: Event) => patchDisplayOption("systemAudio", (e.target as HTMLSelectElement).value as SystemAudioOption)}
                >
                  <option value="include">include</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label>
                <span>windowAudio</span>
                <select
                  .value=${observe(displayOptions$.pipe(map((o) => o.windowAudio)))}
                  @change=${(e: Event) => patchDisplayOption("windowAudio", (e.target as HTMLSelectElement).value as WindowAudioOption)}
                >
                  <option value="window">window</option>
                  <option value="system">system</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label>
                <span>selfBrowserSurface</span>
                <select
                  .value=${observe(displayOptions$.pipe(map((o) => o.selfBrowserSurface)))}
                  @change=${(e: Event) => patchDisplayOption("selfBrowserSurface", (e.target as HTMLSelectElement).value as SelfBrowserSurfaceOption)}
                >
                  <option value="exclude">exclude</option>
                  <option value="include">include</option>
                </select>
              </label>

              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(displayOptions$.pipe(map((o) => o.restrictOwnAudio)))}
                  @change=${(e: Event) => patchDisplayOption("restrictOwnAudio", (e.target as HTMLInputElement).checked)}
                />
                <span>restrictOwnAudio (exclude recorder tab)</span>
              </label>

              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(displayOptions$.pipe(map((o) => o.suppressLocalAudioPlayback)))}
                  @change=${(e: Event) => patchDisplayOption("suppressLocalAudioPlayback", (e.target as HTMLInputElement).checked)}
                />
                <span>suppressLocalAudioPlayback (mute shared tab locally)</span>
              </label>

              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(displayOptions$.pipe(map((o) => o.preferCurrentTab)))}
                  @change=${(e: Event) => patchDisplayOption("preferCurrentTab", (e.target as HTMLInputElement).checked)}
                />
                <span>preferCurrentTab</span>
              </label>
            </div>
          </details>
        </div>
      </div>

      <p class="loopback-tip">
        Tip: Virtual loopback output buses (PipeWire Monitor, BlackHole, VB-Cable, Loopback) also appear in the Input Device dropdown and can be added in
        parallel with physical mics and display/tab captures.
      </p>

      ${observe(errorBanner$)}
    </section>
  `;

  return withEffect(template, syncInputsEffect$);
});
