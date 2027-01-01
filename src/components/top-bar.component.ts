import { html, nothing } from "lit-html";
import { combineLatest, distinctUntilChanged, map, type Observable } from "rxjs";
import { formatBytes, formatDuration } from "../core/manifest";
import type {
  AudioRecordEngine,
  DirectoryHandleLike,
  EnvironmentCapabilities,
  RecPreviewMode,
  RecordingConfig,
  ScreenCaptureOptionsInput,
  SystemAudioOptionsInput,
  TransportState,
} from "../core/types";
import type { DeviceInventory } from "../media/devices";
import { component, observe } from "../ui-kit";
import "./top-bar.component.css";

export interface TopBarProps {
  readonly capabilities: EnvironmentCapabilities;
  readonly devices$: Observable<DeviceInventory>;
  readonly selectedCameraId$: Observable<string>;
  readonly selectedMicId$: Observable<string>;
  readonly requestPtz$: Observable<boolean>;
  readonly screenOptions$: Observable<ScreenCaptureOptionsInput>;
  readonly systemAudioOptions$: Observable<SystemAudioOptionsInput>;
  readonly recordingConfig$: Observable<RecordingConfig>;
  readonly recPreviewMode$: Observable<RecPreviewMode>;
  readonly allowMultipleExpanded$: Observable<boolean>;
  readonly outputFolder$: Observable<DirectoryHandleLike | null>;
  readonly transport$: Observable<TransportState>;
  readonly armedCount$: Observable<number>;
  readonly cameraCount$: Observable<number>;
  readonly onRefreshDevices: () => void;
  readonly onSelectCamera: (id: string) => void;
  readonly onSelectMic: (id: string) => void;
  readonly onTogglePtz: (enabled: boolean) => void;
  readonly onUpdateScreenOptions: (patch: Partial<ScreenCaptureOptionsInput>) => void;
  readonly onUpdateSystemAudioOptions: (patch: Partial<SystemAudioOptionsInput>) => void;
  readonly onAddCamera: () => void;
  readonly onAddScreen: () => void;
  readonly onAddMic: () => void;
  readonly onAddSystemAudio: () => void;
  readonly onRecordToggle: () => void;
  readonly onPauseToggle: () => void;
  readonly onSnapAll: () => void;
  readonly onSetRecPreviewMode: (mode: RecPreviewMode) => void;
  readonly onToggleAllowMultiple: (allow: boolean) => void;
  readonly onUpdateRecordingConfig: (patch: Partial<RecordingConfig>) => void;
  readonly onPickOutputFolder: () => void;
  readonly onClearOutputFolder: () => void;
  readonly onSelectAudioOutput: () => void;
}

const BITRATE_OPTIONS = [
  { label: "4 Mbps", value: 4_000_000 },
  { label: "8 Mbps", value: 8_000_000 },
  { label: "12 Mbps", value: 12_000_000 },
  { label: "20 Mbps", value: 20_000_000 },
  { label: "35 Mbps", value: 35_000_000 },
] as const;

const AUDIO_BITRATE_OPTIONS = [
  { label: "128 kbps", value: 128_000 },
  { label: "192 kbps", value: 192_000 },
  { label: "256 kbps", value: 256_000 },
  { label: "320 kbps", value: 320_000 },
] as const;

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

  const cameraOptions$ = combineLatest([props.devices$, props.selectedCameraId$]).pipe(
    map(
      ([inv, selected]) => html`
        <option value="" ?selected=${selected === ""}>Default camera</option>
        ${inv.cameras.map((d) => html`<option value=${d.deviceId} ?selected=${selected === d.deviceId}>${d.label}</option>`)}
      `,
    ),
  );

  const micOptions$ = combineLatest([props.devices$, props.selectedMicId$]).pipe(
    map(
      ([inv, selected]) => html`
        <option value="" ?selected=${selected === ""}>Default mic</option>
        ${inv.mics.map((d) => html`<option value=${d.deviceId} ?selected=${selected === d.deviceId}>${d.label}</option>`)}
      `,
    ),
  );

  const folderView$ = props.outputFolder$.pipe(
    map((folder) =>
      folder
        ? html`
            <span class="mono">Folder: ${folder.name}</span>
            <button type="button" @click=${props.onClearOutputFolder}>Clear</button>
          `
        : html`
            <button type="button" ?disabled=${!props.capabilities.showDirectoryPicker} @click=${props.onPickOutputFolder}>
              ${props.capabilities.showDirectoryPicker ? "Choose Output Folder" : "Folder API Unsupported"}
            </button>
          `,
    ),
  );

  return html`
    <header class="top-bar">
      <div class="bar-primary">
        <div class="bar-group">
          <strong>Recorder</strong>
          <button type="button" @click=${props.onAddCamera}>+ Camera</button>
          <button type="button" ?disabled=${!props.capabilities.getDisplayMedia} @click=${props.onAddScreen}>+ Screen</button>
          <button type="button" @click=${props.onAddMic}>+ Mic</button>
          <button type="button" ?disabled=${!props.capabilities.getDisplayMedia} @click=${props.onAddSystemAudio}>+ System Audio</button>
        </div>

        <div class="bar-group">
          <label class="inline-check" title="Pause video preview rendering while recording to maximize encoding performance">
            <input
              type="checkbox"
              .checked=${observe(props.recPreviewMode$.pipe(map((m) => m === "off")))}
              @change=${(e: Event) => props.onSetRecPreviewMode((e.target as HTMLInputElement).checked ? "off" : "live")}
            />
            Pause preview on rec
          </label>

          <span class=${observe(statusClass$)}>${observe(timecodeText$)}</span>
          <span class="mono muted">${observe(bytesText$)}</span>

          <button type="button" ?disabled=${observe(props.cameraCount$.pipe(map((n) => n === 0)))} @click=${props.onSnapAll}>Snap All</button>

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
            class=${observe(isRecordingOrPaused$.pipe(map((active) => (active ? "is-recording-btn" : ""))))}
            ?disabled=${observe(recordDisabled$)}
            @click=${props.onRecordToggle}
          >
            ${observe(recordButtonLabel$)}
          </button>
        </div>
      </div>

      <div class="bar-secondary">
        <details>
          <summary>Devices &amp; Capture Options</summary>
          <div class="options-grid">
            <label>
              Camera
              <select @change=${(e: Event) => props.onSelectCamera((e.target as HTMLSelectElement).value)}>
                ${observe(cameraOptions$)}
              </select>
            </label>

            <label class="inline-check">
              <input
                type="checkbox"
                .checked=${observe(props.requestPtz$)}
                @change=${(e: Event) => props.onTogglePtz((e.target as HTMLInputElement).checked)}
              />
              PTZ permission
            </label>

            <label>
              Mic
              <select @change=${(e: Event) => props.onSelectMic((e.target as HTMLSelectElement).value)}>
                ${observe(micOptions$)}
              </select>
            </label>

            <button type="button" @click=${props.onRefreshDevices}>Unlock / Refresh Devices</button>

            <label>
              Screen surface
              <select
                .value=${observe(props.screenOptions$.pipe(map((o) => o.displaySurface)))}
                @change=${(e: Event) =>
                  props.onUpdateScreenOptions({ displaySurface: (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["displaySurface"] })}
              >
                <option value="auto">Auto</option>
                <option value="monitor">Monitor</option>
                <option value="window">Window</option>
                <option value="browser">Tab</option>
              </select>
            </label>

            <label>
              Cursor
              <select
                .value=${observe(props.screenOptions$.pipe(map((o) => o.cursor)))}
                @change=${(e: Event) => props.onUpdateScreenOptions({ cursor: (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["cursor"] })}
              >
                <option value="always">Always</option>
                <option value="motion">Motion</option>
                <option value="never">Never</option>
              </select>
            </label>

            <label>
              Window audio
              <select
                .value=${observe(props.screenOptions$.pipe(map((o) => o.windowAudio)))}
                @change=${(e: Event) => {
                  const val = (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["windowAudio"];
                  props.onUpdateScreenOptions({ windowAudio: val });
                  props.onUpdateSystemAudioOptions({ windowAudio: val });
                }}
              >
                <option value="window">Window</option>
                <option value="system">System</option>
                <option value="exclude">Exclude</option>
              </select>
            </label>

            <label class="inline-check">
              <input
                type="checkbox"
                .checked=${observe(props.screenOptions$.pipe(map((o) => o.requestAudio)))}
                @change=${(e: Event) => props.onUpdateScreenOptions({ requestAudio: (e.target as HTMLInputElement).checked })}
              />
              Screen audio
            </label>

            <label class="inline-check">
              <input
                type="checkbox"
                .checked=${observe(props.systemAudioOptions$.pipe(map((o) => o.restrictOwnAudio)))}
                @change=${(e: Event) => {
                  const checked = (e.target as HTMLInputElement).checked;
                  props.onUpdateScreenOptions({ restrictOwnAudio: checked });
                  props.onUpdateSystemAudioOptions({ restrictOwnAudio: checked });
                }}
              />
              Restrict own audio
            </label>

            <label class="inline-check">
              <input
                type="checkbox"
                .checked=${observe(props.systemAudioOptions$.pipe(map((o) => o.suppressLocalAudioPlayback)))}
                @change=${(e: Event) => {
                  const checked = (e.target as HTMLInputElement).checked;
                  props.onUpdateScreenOptions({ suppressLocalAudioPlayback: checked });
                  props.onUpdateSystemAudioOptions({ suppressLocalAudioPlayback: checked });
                }}
              />
              Suppress local playback
            </label>
          </div>
        </details>

        <details>
          <summary>Recording &amp; Output</summary>
          <div class="options-grid">
            <label>
              Video codec
              <select
                .value=${observe(props.recordingConfig$.pipe(map((c) => c.videoMimeType)))}
                @change=${(e: Event) => props.onUpdateRecordingConfig({ videoMimeType: (e.target as HTMLSelectElement).value })}
              >
                ${
                  props.capabilities.videoMimeTypes.length === 0
                    ? html`<option value="">Browser default</option>`
                    : props.capabilities.videoMimeTypes.map((mime) => html`<option value=${mime}>${mime}</option>`)
                }
              </select>
            </label>

            <label>
              Video bitrate
              <select
                .value=${observe(props.recordingConfig$.pipe(map((c) => String(c.videoBitsPerSecond))))}
                @change=${(e: Event) => props.onUpdateRecordingConfig({ videoBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
              >
                ${BITRATE_OPTIONS.map((opt) => html`<option value=${String(opt.value)}>${opt.label}</option>`)}
              </select>
            </label>

            <label>
              Audio format
              <select
                .value=${observe(props.recordingConfig$.pipe(map((c) => c.audioEngine)))}
                @change=${(e: Event) => props.onUpdateRecordingConfig({ audioEngine: (e.target as HTMLSelectElement).value as AudioRecordEngine })}
              >
                <option value="wav-16">Lossless WAV (16-bit PCM)</option>
                <option value="wav-32f">Lossless WAV (32-bit float)</option>
                <option value="media-recorder">Compressed (MediaRecorder)</option>
              </select>
            </label>

            <label>
              Audio codec
              <select
                .value=${observe(props.recordingConfig$.pipe(map((c) => c.audioMimeType)))}
                @change=${(e: Event) => props.onUpdateRecordingConfig({ audioMimeType: (e.target as HTMLSelectElement).value })}
              >
                ${
                  props.capabilities.audioMimeTypes.length === 0
                    ? html`<option value="">Browser default</option>`
                    : props.capabilities.audioMimeTypes.map((mime) => html`<option value=${mime}>${mime}</option>`)
                }
              </select>
            </label>

            <label>
              Audio bitrate
              <select
                .value=${observe(props.recordingConfig$.pipe(map((c) => String(c.audioBitsPerSecond))))}
                @change=${(e: Event) => props.onUpdateRecordingConfig({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
              >
                ${AUDIO_BITRATE_OPTIONS.map((opt) => html`<option value=${String(opt.value)}>${opt.label}</option>`)}
              </select>
            </label>

            ${observe(folderView$)}
            ${props.capabilities.selectAudioOutput ? html`<button type="button" @click=${props.onSelectAudioOutput}>Select Monitor Output</button>` : nothing}

            <label class="inline-check">
              <input
                type="checkbox"
                .checked=${observe(props.allowMultipleExpanded$)}
                @change=${(e: Event) => props.onToggleAllowMultiple((e.target as HTMLInputElement).checked)}
              />
              Allow multiple expanded
            </label>
          </div>
        </details>
      </div>
    </header>
  `;
});
