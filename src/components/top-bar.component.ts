import { html, nothing } from "lit-html";
import { BehaviorSubject, combineLatest, distinctUntilChanged, map, type Observable } from "rxjs";
import { formatBytes, formatDuration } from "../core/manifest";
import type { DisplayAudioPrefs } from "../core/store";
import type { DirectoryHandleLike, EnvironmentCapabilities, StorageUsageEstimate, TransportState } from "../core/types";
import { component, observe } from "../ui-kit";
import "./top-bar.component.css";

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
  const settingsOpen$ = new BehaviorSubject<boolean>(false);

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
            <span class="mono">Export folder: ${folder.name}</span>
            <button type="button" @click=${props.onClearOutputFolder}>Clear</button>
          `
        : html`
            <button
              type="button"
              ?disabled=${!props.capabilities.showDirectoryPicker}
              title="Choose a local folder for fast batch export via the File System Access API"
              @click=${props.onPickOutputFolder}
            >
              ${props.capabilities.showDirectoryPicker ? "Choose Export Folder" : "Folder Export Unsupported"}
            </button>
          `,
    ),
  );

  const storageSummary$ = combineLatest([props.storageUsage$, props.vaultKind$]).pipe(
    map(([usage, kind]) => {
      const label =
        kind === "opfs" ? html`<abbr title="Origin Private File System: sandboxed disk-backed browser storage">OPFS</abbr>` : html`<span>Memory</span>`;
      if (!usage) {
        return html`<span class="mono muted">${label} storage</span>`;
      }
      const used = formatBytes(usage.usageBytes);
      const quota = usage.quotaBytes > 0 ? ` / ${formatBytes(usage.quotaBytes)}` : "";
      const persisted = usage.persisted ? " · persistent" : "";
      return html`<span class="mono muted">${label}: ${used}${quota}${persisted}</span>`;
    }),
  );

  const settingsPanel$ = settingsOpen$.pipe(
    map((open) =>
      !open
        ? nothing
        : html`
            <div class="settings-panel">
              <div class="options-grid">
                ${observe(folderView$)} ${observe(storageSummary$)}

                <button type="button" title="Request camera and microphone permissions to list all hardware device names" @click=${props.onRefreshDevices}>
                  Refresh Devices
                </button>

                ${
                  props.capabilities.selectAudioOutput
                    ? html`
                        <button type="button" title="Authorize an audio output device for headphone monitoring" @click=${props.onSelectAudioOutput}>
                          Select Monitor Output
                        </button>
                      `
                    : nothing
                }

                <label class="inline-check" title="Allow enlarging more than one list item at a time">
                  <input
                    type="checkbox"
                    .checked=${observe(props.allowMultipleExpanded$)}
                    @change=${(e: Event) => props.onToggleAllowMultiple((e.target as HTMLInputElement).checked)}
                  />
                  Allow multiple expanded
                </label>

                <label
                  class="inline-check"
                  title="Exclude audio produced by this recorder tab itself (such as headphone monitoring or playback) from screen/system audio captures (applies on next pick)"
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
                  Restrict own audio
                </label>

                <label
                  class="inline-check"
                  title="Mute local speaker playback of a captured browser tab while recording so it does not bleed into open microphones (applies on next pick)"
                >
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
                  Suppress local playback
                </label>
              </div>
            </div>
          `,
    ),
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

          <button
            type="button"
            class=${observe(settingsOpen$.pipe(map((open) => (open ? "is-active-toggle" : ""))))}
            aria-expanded=${observe(settingsOpen$.pipe(map((open) => String(open))))}
            title="Toggle global settings"
            @click=${() => settingsOpen$.next(!settingsOpen$.value)}
          >
            Settings
          </button>
        </div>
      </div>

      ${observe(settingsPanel$)}
    </header>
  `;
});
