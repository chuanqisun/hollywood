import { html, nothing } from "lit-html";
import { combineLatest, map } from "rxjs";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { formatBytes } from "../../shared/format";
import type { SourceKind } from "../../shared/media-types";
import { select } from "../../shared/rx";
import { FieldRow } from "../../shared/ui/field-row.component";
import { FormSection } from "../../shared/ui/form-section.component";
import { component, observe } from "../../ui-kit";
import type { DeviceManager } from "../devices/device-manager";
import type { OutputsController } from "../outputs/outputs-controller";
import type { PreferencesStore } from "../preferences/preferences-store";
import "./settings-dialog.component.css";

const GITHUB_PROJECT_URL = "http://github.com/chuanqisun/hollywood";

const SOURCE_TYPES: readonly (readonly [SourceKind, string])[] = [
  ["camera", "Camera"],
  ["screen", "Screen"],
  ["mic", "Microphone"],
  ["system-audio", "System audio"],
];

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ["Space", "Start or stop recording armed sources"],
  ["P", "Snap photos from all active cameras"],
  ["Esc", "Close open panels or collapse sources"],
  ["Shift + Click", "Expand a source without closing others"],
  ["Drag preview", "Draw focus & exposure measuring area"],
  ["Scroll", "Adjust focus & exposure sliders (hold Shift for 5×)"],
];

export interface SettingsDialogProps {
  readonly dialogId: string;
  readonly capabilities: EnvironmentCapabilities;
  readonly preferences: PreferencesStore;
  readonly devices: DeviceManager;
  readonly outputs: OutputsController;
  readonly onResetAllPreferences: () => void;
}

export const SettingsDialog = component((props: SettingsDialogProps) => {
  const { preferences, devices, outputs, capabilities } = props;

  const folderView$ = outputs.exportFolder$.pipe(
    map((folder) =>
      folder
        ? html`<span class="mono">${folder.name}</span><button type="button" @click=${() => outputs.clearExportFolder()}>Clear</button>`
        : html`<button
            type="button"
            ?disabled=${!capabilities.showDirectoryPicker}
            title="Choose a local folder for batch export"
            @click=${() => void outputs.pickExportFolder()}
          >
            ${capabilities.showDirectoryPicker ? "Choose Folder" : "Unsupported"}
          </button>`,
    ),
  );

  const storageSummary$ = combineLatest([outputs.storageUsage$, outputs.vaultKind$]).pipe(
    map(([usage, kind]) => {
      const backing = kind === "opfs" ? "Local" : "Memory";
      return html`<span class="mono muted">${usage ? `${formatBytes(usage.usageBytes)} (${backing})` : backing}</span>`;
    }),
  );

  const defaultsView$ = combineLatest([preferences.snapshot$, preferences.deviceProfiles$]).pipe(
    map(([snap, profiles]) =>
      FormSection({
        title: "Saved Preferences",
        action:
          snap.customizedTypes.size > 0 || profiles.length > 0
            ? html`<button
                type="button"
                title="Reset all source defaults and per-device overrides back to built-in smart defaults"
                @click=${props.onResetAllPreferences}
              >
                Reset All
              </button>`
            : nothing,
        content: html`
          ${SOURCE_TYPES.map(([kind, label]) =>
            FieldRow({
              label,
              control: html`
                <span class="mono muted">${formatTypeSummary(kind, snap.types)}</span>
                ${snap.customizedTypes.has(kind) ? html`<button type="button" @click=${() => preferences.resetTypePrefs(kind)}>Reset</button>` : nothing}
              `,
            }),
          )}
          ${FieldRow({
            label: "Devices",
            control:
              profiles.length > 0
                ? html`
                    <div class="device-profile-list">
                      ${profiles.map(
                        (p) => html`
                          <div class="device-profile-row">
                            <span class="device-profile-name" title=${p.label}>${p.customLabel ? `${p.customLabel} (${p.label})` : p.label}</span>
                            <button
                              type="button"
                              title="Reset this device back to its source-type default"
                              @click=${() => preferences.deleteDeviceProfile(p.kind, p.key)}
                            >
                              Reset
                            </button>
                          </div>
                        `,
                      )}
                    </div>
                  `
                : html`<span class="muted">No per-device overrides saved yet.</span>`,
          })}
        `,
      }),
    ),
  );

  return html`
    <dialog id=${props.dialogId} class="settings-dialog" closedby="any" aria-labelledby="app-menu-title">
      <div class="dialog-head">
        <strong id="app-menu-title">Menu</strong>
        <button type="button" class="btn-icon" commandfor=${props.dialogId} command="close" aria-label="Close menu">×</button>
      </div>

      <div class="dialog-body">
        ${FormSection({
          title: "Preferences",
          content: html`
            ${FieldRow({
              label: "Layout",
              control: html`
                <label class="check-label" title="Allow more than one source panel to stay expanded at the same time">
                  <input
                    type="checkbox"
                    .checked=${observe(preferences.allowMultipleExpanded$)}
                    @change=${(e: Event) => preferences.updateApp({ allowMultipleExpanded: (e.target as HTMLInputElement).checked })}
                  />
                  Keep multiple sources open
                </label>
              `,
            })}
            ${FieldRow({
              label: "Screen audio",
              control: html`
                <label
                  class="check-label"
                  title="Exclude audio produced by this recorder tab itself when capturing screen or system audio (applies on next pick)"
                >
                  <input
                    type="checkbox"
                    .checked=${observe(select(preferences.displayAudio$, (p) => p.restrictOwnAudio))}
                    @change=${(e: Event) => preferences.updateDisplayAudio({ restrictOwnAudio: (e.target as HTMLInputElement).checked })}
                  />
                  Exclude app audio
                </label>
                <label class="check-label" title="Mute local speaker playback of a shared browser tab while still recording its audio (applies on next pick)">
                  <input
                    type="checkbox"
                    .checked=${observe(select(preferences.displayAudio$, (p) => p.suppressLocalAudioPlayback))}
                    @change=${(e: Event) => preferences.updateDisplayAudio({ suppressLocalAudioPlayback: (e.target as HTMLInputElement).checked })}
                  />
                  Mute shared tab
                </label>
              `,
            })}
          `,
        })}
        ${observe(defaultsView$)}
        ${FormSection({
          title: "Devices",
          content: FieldRow({
            label: "Hardware",
            control: html`
              <button
                type="button"
                title="Request camera and microphone permissions to list all hardware device names"
                @click=${() => void devices.refresh(true)}
              >
                Refresh Devices
              </button>
              ${capabilities.selectAudioOutput ? html`<button type="button" title="Authorize an audio output device for live monitoring" @click=${() => void devices.selectAudioOutput()}>Select Monitor Output</button>` : nothing}
            `,
          }),
        })}
        ${FormSection({
          title: "Storage & Export",
          content: html`
            ${FieldRow({ label: "Export folder", control: html`${observe(folderView$)}` })}
            ${FieldRow({ label: "Usage", control: html`${observe(storageSummary$)}` })}
          `,
        })}
        ${FormSection({
          title: "Shortcuts & Controls",
          content: html`<div class="shortcut-list">
            ${SHORTCUTS.map(([key, desc]) => FieldRow({ label: html`<kbd class="mono shortcut-key">${key}</kbd>`, control: html`<span>${desc}</span>` }))}
          </div>`,
        })}
      </div>

      <div class="dialog-foot">
        <div class="foot-links">
          <a class="foot-link muted" href="./design-system.html" target="_blank" rel="noopener noreferrer">Design System ↗</a>
          <a class="foot-link muted" href=${GITHUB_PROJECT_URL} target="_blank" rel="noopener noreferrer">GitHub ↗</a>
        </div>
        <button type="button" commandfor=${props.dialogId} command="close">Close</button>
      </div>
    </dialog>
  `;
});

function formatTypeSummary(kind: SourceKind, types: PreferencesStore["snapshot$"]["value"]["types"]): string {
  if (kind === "camera") {
    const c = types.camera;
    return `${c.width}×${c.height} · ${c.frameRate ? `${c.frameRate} fps` : "Auto fps"} · ${Math.round(c.videoBitsPerSecond / 1_000_000)} Mbps`;
  }
  if (kind === "screen") {
    const s = types.screen;
    return `${Math.round(s.videoBitsPerSecond / 1_000_000)} Mbps · ${s.contentHint || "Auto"}`;
  }
  const a = kind === "mic" ? types.mic : types["system-audio"];
  const engine = a.audioEngine === "media-recorder" ? "Compressed" : a.audioEngine === "wav-32f" ? "WAV 32-bit" : "WAV 16-bit";
  return `${engine} · ${Math.round(a.gain * 100)}% gain`;
}
