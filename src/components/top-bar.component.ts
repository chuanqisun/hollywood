import { html, nothing } from "lit-html";
import { combineLatest, distinctUntilChanged, map, type Observable } from "rxjs";
import { formatBytes, formatDuration } from "../core/manifest";
import type { DisplayAudioPrefs } from "../core/store";
import type { DirectoryHandleLike, EnvironmentCapabilities, StorageUsageEstimate, TransportState } from "../core/types";
import { component, observe } from "../ui-kit";
import "./top-bar.component.css";

const MENU_DIALOG_ID = "app-menu-dialog";
const GITHUB_PROJECT_URL = "http://github.com/chuanqisun/hollywood";

export interface TopBarProps {
  readonly capabilities: EnvironmentCapabilities;
  readonly allowMultipleExpanded$: Observable<boolean>;
  readonly displayAudioPrefs$: Observable<DisplayAudioPrefs>;
  readonly outputFolder$: Observable<DirectoryHandleLike | null>;
  readonly storageUsage$: Observable<StorageUsageEstimate | null>;
  readonly vaultKind$: Observable<"opfs" | "memory">;
  readonly transport$: Observable<TransportState>;
  readonly armedCount$: Observable<number>;
  readonly cameraCount$: Observable<number>;
  readonly onRefreshDevices: () => void;
  readonly onAddCamera: () => void;
  readonly onAddScreen: () => void;
  readonly onAddMic: () => void;
  readonly onRecordToggle: () => void;
  readonly onPauseToggle: () => void;
  readonly onSnapAll: () => void;
  readonly onToggleAllowMultiple: (allow: boolean) => void;
  readonly onUpdateDisplayAudioPrefs: (patch: Partial<DisplayAudioPrefs>) => void;
  readonly onPickOutputFolder: () => void;
  readonly onClearOutputFolder: () => void;
  readonly onSelectAudioOutput: () => void;
}

export const TopBar = component((props: TopBarProps) => {
  const isRecordingOrPaused$ = props.transport$.pipe(
    map((t) => t.status === "recording" || t.status === "paused"),
    distinctUntilChanged(),
  );
  const isPaused$ = props.transport$.pipe(
    map((t) => t.status === "paused"),
    distinctUntilChanged(),
  );
  const isStopping$ = props.transport$.pipe(
    map((t) => t.status === "stopping"),
    distinctUntilChanged(),
  );

  const recordButtonLabel$ = combineLatest([props.transport$, props.armedCount$]).pipe(
    map(([t, armed]) => {
      if (t.status === "stopping") return "Stopping…";
      if (t.status === "recording" || t.status === "paused") return "Stop";
      return `Record (${armed})`;
    }),
    distinctUntilChanged(),
  );

  const recordDisabled$ = combineLatest([props.transport$, props.armedCount$]).pipe(
    map(([t, armed]) => t.status === "stopping" || (t.status === "idle" && armed === 0)),
    distinctUntilChanged(),
  );

  const timecodeText$ = props.transport$.pipe(
    map((t) => formatDuration(t.elapsedMs)),
    distinctUntilChanged(),
  );
  const bytesText$ = props.transport$.pipe(
    map((t) => (t.totalBytes > 0 ? formatBytes(t.totalBytes) : "")),
    distinctUntilChanged(),
  );
  const statusClass$ = props.transport$.pipe(
    map((t) => (t.status === "recording" ? "mono is-recording" : "mono")),
    distinctUntilChanged(),
  );

  const folderView$ = props.outputFolder$.pipe(
    map((folder) =>
      folder
        ? html`
            <span class="mono">${folder.name}</span>
            <button type="button" @click=${props.onClearOutputFolder}>Clear</button>
          `
        : html`
            <button
              type="button"
              ?disabled=${!props.capabilities.showDirectoryPicker}
              title="Choose a local folder for batch export"
              @click=${props.onPickOutputFolder}
            >
              ${props.capabilities.showDirectoryPicker ? "Choose Folder" : "Unsupported"}
            </button>
          `,
    ),
  );

  const storageSummary$ = combineLatest([props.storageUsage$, props.vaultKind$]).pipe(
    map(([usage, kind]) => {
      const backing = kind === "opfs" ? "Local" : "Memory";
      if (!usage) {
        return html`<span class="mono muted">${backing}</span>`;
      }
      return html`<span class="mono muted">${formatBytes(usage.usageBytes)} (${backing})</span>`;
    }),
  );

  return html`
    <header class="top-bar">
      <div class="bar-primary">
        <div class="bar-group">
          <strong>Recorder</strong>
          <button type="button" @click=${props.onAddCamera}>+ Camera</button>
          <button
            type="button"
            title="Share a screen, window, or tab. If you include audio, both Screen and Audio are added as separate items."
            ?disabled=${!props.capabilities.getDisplayMedia}
            @click=${props.onAddScreen}
          >
            + Screen
          </button>
          <button type="button" @click=${props.onAddMic}>+ Mic</button>
        </div>

        <div class="bar-group">
          <span class=${observe(statusClass$)}>${observe(timecodeText$)}</span>
          <span class="mono muted">${observe(bytesText$)}</span>

          <button
            type="button"
            class=${observe(isRecordingOrPaused$.pipe(map((active) => (active ? "is-recording-btn" : ""))))}
            ?disabled=${observe(recordDisabled$)}
            title="Start or stop parallel recording of all armed sources (Shortcut: Space)"
            @click=${props.onRecordToggle}
          >
            ${observe(recordButtonLabel$)}
          </button>

          <button
            type="button"
            ?hidden=${observe(isRecordingOrPaused$.pipe(map((active) => !active)))}
            ?disabled=${observe(isStopping$)}
            @click=${props.onPauseToggle}
          >
            ${observe(isPaused$.pipe(map((p) => (p ? "Resume" : "Pause"))))}
          </button>

          <button
            type="button"
            title="Capture still photos from all open cameras simultaneously (Shortcut: P)"
            ?disabled=${observe(props.cameraCount$.pipe(map((n) => n === 0)))}
            @click=${props.onSnapAll}
          >
            Snap All
          </button>

          <button type="button" commandfor=${MENU_DIALOG_ID} command="show-modal">Menu</button>
        </div>
      </div>

      <dialog id=${MENU_DIALOG_ID} class="menu-dialog" closedby="any" aria-labelledby="app-menu-title">
        <div class="dialog-head">
          <strong id="app-menu-title">Menu</strong>
          <button type="button" commandfor=${MENU_DIALOG_ID} command="close" aria-label="Close menu">×</button>
        </div>

        <div class="dialog-body">
          <section class="form-group">
            <div class="group-head"><span>Preferences</span></div>

            <div class="field-row">
              <span class="field-label">Layout</span>
              <div class="field-control">
                <label class="check-label" title="Allow more than one source panel to stay expanded at the same time">
                  <input
                    type="checkbox"
                    .checked=${observe(props.allowMultipleExpanded$)}
                    @change=${(e: Event) => props.onToggleAllowMultiple((e.target as HTMLInputElement).checked)}
                  />
                  Keep multiple sources open
                </label>
              </div>
            </div>

            <div class="field-row">
              <span class="field-label">Screen audio</span>
              <div class="field-control">
                <label
                  class="check-label"
                  title="Exclude audio produced by this recorder tab itself when capturing screen or system audio (applies on next pick)"
                >
                  <input
                    type="checkbox"
                    .checked=${observe(
                      props.displayAudioPrefs$.pipe(
                        map((p) => p.restrictOwnAudio),
                        distinctUntilChanged(),
                      ),
                    )}
                    @change=${(e: Event) => props.onUpdateDisplayAudioPrefs({ restrictOwnAudio: (e.target as HTMLInputElement).checked })}
                  />
                  Exclude app audio
                </label>

                <label class="check-label" title="Mute local speaker playback of a shared browser tab while still recording its audio (applies on next pick)">
                  <input
                    type="checkbox"
                    .checked=${observe(
                      props.displayAudioPrefs$.pipe(
                        map((p) => p.suppressLocalAudioPlayback),
                        distinctUntilChanged(),
                      ),
                    )}
                    @change=${(e: Event) => props.onUpdateDisplayAudioPrefs({ suppressLocalAudioPlayback: (e.target as HTMLInputElement).checked })}
                  />
                  Mute shared tab
                </label>
              </div>
            </div>
          </section>

          <section class="form-group">
            <div class="group-head"><span>Devices</span></div>

            <div class="field-row">
              <span class="field-label">Hardware</span>
              <div class="field-control">
                <button type="button" title="Request camera and microphone permissions to list all hardware device names" @click=${props.onRefreshDevices}>
                  Refresh Devices
                </button>
                ${
                  props.capabilities.selectAudioOutput
                    ? html`
                        <button type="button" title="Authorize an audio output device for live monitoring" @click=${props.onSelectAudioOutput}>
                          Select Monitor Output
                        </button>
                      `
                    : nothing
                }
              </div>
            </div>
          </section>

          <section class="form-group">
            <div class="group-head"><span>Storage &amp; Export</span></div>

            <div class="field-row">
              <span class="field-label">Export folder</span>
              <div class="field-control">${observe(folderView$)}</div>
            </div>

            <div class="field-row">
              <span class="field-label">Usage</span>
              <div class="field-control">${observe(storageSummary$)}</div>
            </div>
          </section>

          <section class="form-group">
            <div class="group-head"><span>Shortcuts &amp; Controls</span></div>

            <div class="shortcut-list">
              <div class="field-row">
                <kbd class="mono shortcut-key">Space</kbd>
                <span>Start or stop recording armed sources</span>
              </div>
              <div class="field-row">
                <kbd class="mono shortcut-key">P</kbd>
                <span>Snap photos from all active cameras</span>
              </div>
              <div class="field-row">
                <kbd class="mono shortcut-key">Esc</kbd>
                <span>Close open panels or collapse sources</span>
              </div>
              <div class="field-row">
                <kbd class="mono shortcut-key">Shift + Click</kbd>
                <span>Expand a source without closing others</span>
              </div>
              <div class="field-row">
                <kbd class="mono shortcut-key">Drag preview</kbd>
                <span>Draw focus &amp; exposure measuring area</span>
              </div>
              <div class="field-row">
                <kbd class="mono shortcut-key">Scroll</kbd>
                <span>Adjust focus &amp; exposure sliders (hold Shift for 5×)</span>
              </div>
            </div>
          </section>
        </div>

        <div class="dialog-foot">
          <a class="repo-link muted" href=${GITHUB_PROJECT_URL} target="_blank" rel="noopener noreferrer">GitHub ↗</a>
          <button type="button" commandfor=${MENU_DIALOG_ID} command="close">Close</button>
        </div>
      </dialog>
    </header>
  `;
});
