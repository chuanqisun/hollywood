import { html, nothing } from "lit-html";
import { combineLatest, distinctUntilChanged, map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import { formatDeviceLabel } from "./device-manager";
import { formatBytes, formatDuration } from "./session-manifest";
import "./transport-bar.component.css";
import type {
  BitrateModeOption,
  CapabilityReport,
  DeviceInventory,
  DirectoryTarget,
  RecorderConfig,
  RecordingEngine,
  TransportState,
  WavBitDepth,
} from "./types";

const BITRATE_OPTIONS = [64000, 128000, 192000, 256000, 320000] as const;

export interface TransportBarProps {
  readonly report: CapabilityReport;
  readonly config$: Observable<RecorderConfig>;
  readonly transport$: Observable<TransportState>;
  readonly armedCount$: Observable<number>;
  readonly devices$: Observable<DeviceInventory>;
  readonly globalSinkId$: Observable<string>;
  readonly directoryTarget$: Observable<DirectoryTarget>;
  readonly onUpdateConfig: (patch: Partial<RecorderConfig>) => void;
  readonly onGlobalSinkChange: (sinkId: string) => void;
  readonly onPickDirectory: () => void;
  readonly onClearDirectory: () => void;
  readonly onStartRecording: () => void;
  readonly onPauseResume: () => void;
  readonly onStopRecording: () => void;
}

export const TransportBarComponent = component((props: TransportBarProps) => {
  const supportedMimes = props.report.mimeTypes.filter((m) => m.supported);
  const isBusyRecording$ = props.transport$.pipe(
    map((t) => t.status !== "idle"),
    distinctUntilChanged(),
  );

  const recordBtnDisabled$ = combineLatest([isBusyRecording$, props.armedCount$]).pipe(
    map(([busy, armed]) => busy || armed === 0),
    distinctUntilChanged(),
  );

  const recordBtnLabel$ = props.armedCount$.pipe(
    map((n) => `● Record Armed (${n})`),
    distinctUntilChanged(),
  );

  const pauseDisabled$ = props.transport$.pipe(
    map((t) => t.status === "idle" || !t.canPause),
    distinctUntilChanged(),
  );
  const pauseLabel$ = props.transport$.pipe(
    map((t) => (t.status === "paused" ? "▶ Resume All" : "❚❚ Pause All")),
    distinctUntilChanged(),
  );
  const stopDisabled$ = isBusyRecording$.pipe(map((busy) => !busy));

  const statusBadgeClass$ = props.transport$.pipe(
    map((t) => (t.status === "recording" ? "status-pill is-rec" : t.status === "paused" ? "status-pill is-paused" : "status-pill")),
    distinctUntilChanged(),
  );
  const statusBadgeLabel$ = props.transport$.pipe(
    map((t) => (t.status === "recording" ? "RECORDING" : t.status === "paused" ? "PAUSED" : "IDLE")),
    distinctUntilChanged(),
  );
  const elapsedText$ = props.transport$.pipe(
    map((t) => formatDuration(t.elapsedMs)),
    distinctUntilChanged(),
  );
  const bytesText$ = props.transport$.pipe(
    map((t) => formatBytes(t.activeBytes)),
    distinctUntilChanged(),
  );
  const activeTrackText$ = props.transport$.pipe(
    map((t) => `${t.activeTrackCount} stem${t.activeTrackCount === 1 ? "" : "s"}`),
    distinctUntilChanged(),
  );

  const transportError$ = props.transport$.pipe(
    map((t) => t.error),
    distinctUntilChanged(),
    map((error) => (error ? html`<div class="transport-error" role="alert">${error}</div>` : nothing)),
  );

  const engineSpecificControls$ = combineLatest([props.config$, isBusyRecording$]).pipe(
    map(([cfg, locked]) =>
      cfg.engine === "media-recorder"
        ? html`
            <label>
              <span>MIME</span>
              <select
                ?disabled=${locked || supportedMimes.length === 0}
                @change=${(e: Event) => props.onUpdateConfig({ mimeType: (e.target as HTMLSelectElement).value })}
              >
                ${
                  supportedMimes.length === 0
                    ? html`<option value="">Browser Default</option>`
                    : supportedMimes.map((item) => html`<option value=${item.mimeType} ?selected=${cfg.mimeType === item.mimeType}>${item.mimeType}</option>`)
                }
              </select>
            </label>

            <label>
              <span>Bitrate</span>
              <select ?disabled=${locked} @change=${(e: Event) => props.onUpdateConfig({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}>
                ${BITRATE_OPTIONS.map((bps) => html`<option value=${String(bps)} ?selected=${cfg.audioBitsPerSecond === bps}>${bps / 1000} kbps</option>`)}
              </select>
            </label>

            <label>
              <span>Mode</span>
              <select
                ?disabled=${locked}
                @change=${(e: Event) => props.onUpdateConfig({ audioBitrateMode: (e.target as HTMLSelectElement).value as BitrateModeOption })}
              >
                <option value="variable" ?selected=${cfg.audioBitrateMode === "variable"}>VBR (variable)</option>
                <option value="constant" ?selected=${cfg.audioBitrateMode === "constant"}>CBR (constant)</option>
              </select>
            </label>
          `
        : html`
            <label>
              <span>WAV Format</span>
              <select
                ?disabled=${locked}
                @change=${(e: Event) => props.onUpdateConfig({ wavBitDepth: Number((e.target as HTMLSelectElement).value) as WavBitDepth })}
              >
                <option value="16" ?selected=${cfg.wavBitDepth === 16}>16-bit PCM (Int16)</option>
                <option value="32" ?selected=${cfg.wavBitDepth === 32}>32-bit PCM (IEEE Float)</option>
              </select>
            </label>
          `,
    ),
  );

  const sinkOptionsView$ = combineLatest([props.devices$, props.globalSinkId$]).pipe(
    map(
      ([inv, sinkId]) => html`
        <option value="" ?selected=${sinkId === ""}>System Default Output</option>
        ${inv.audioOutputs.map(
          (dev, idx) => html`<option value=${dev.deviceId} ?selected=${sinkId === dev.deviceId}>${formatDeviceLabel(dev, idx, "Output")}</option>`,
        )}
      `,
    ),
  );

  const directoryView$ = props.directoryTarget$.pipe(
    map((dir) =>
      !props.report.apis.showDirectoryPicker
        ? html`<span class="dir-unsupported" title="Chromium File System Access API required">Auto-save folder unavailable</span>`
        : dir.handle
          ? html`
              <span class="dir-chosen">Folder: <strong>${dir.name}</strong></span>
              <button type="button" @click=${props.onPickDirectory}>Change</button>
              <button type="button" @click=${props.onClearDirectory}>Clear</button>
            `
          : html`
              <button type="button" @click=${props.onPickDirectory}>Choose Output Folder</button>
              ${dir.error ? html`<span class="dir-error">${dir.error}</span>` : nothing}
            `,
    ),
  );

  return html`
    <section class="transport-bar">
      <div class="transport-main">
        <div class="transport-buttons">
          <button type="button" class="btn-record" ?disabled=${observe(recordBtnDisabled$)} @click=${props.onStartRecording}>
            ${observe(recordBtnLabel$)}
          </button>
          <button type="button" ?disabled=${observe(pauseDisabled$)} @click=${props.onPauseResume}>${observe(pauseLabel$)}</button>
          <button type="button" class="btn-stop" ?disabled=${observe(stopDisabled$)} @click=${props.onStopRecording}>■ Stop All</button>
        </div>

        <div class="transport-telemetry">
          <span class=${observe(statusBadgeClass$)}>${observe(statusBadgeLabel$)}</span>
          <span class="telemetry-value">${observe(elapsedText$)}</span>
          <span class="telemetry-meta">${observe(activeTrackText$)}</span>
          <span class="telemetry-meta">${observe(bytesText$)}</span>
        </div>

        <div class="transport-engine">
          <label>
            <span>Engine</span>
            <select
              ?disabled=${observe(isBusyRecording$)}
              @change=${(e: Event) => props.onUpdateConfig({ engine: (e.target as HTMLSelectElement).value as RecordingEngine })}
            >
              <option value="media-recorder" ?selected=${observe(props.config$.pipe(map((c) => c.engine === "media-recorder")))}>
                MediaRecorder (Compressed)
              </option>
              <option value="pcm-wav" ?selected=${observe(props.config$.pipe(map((c) => c.engine === "pcm-wav")))}>Lossless PCM WAV (Worklet)</option>
            </select>
          </label>
          ${observe(engineSpecificControls$)}
        </div>

        <div class="transport-routing">
          <label
            title=${props.report.apis.htmlMediaElementSetSinkId ? "Global sink for headphone monitor & stem playback" : "setSinkId not supported in this browser"}
          >
            <span>Output Sink</span>
            <select
              ?disabled=${!props.report.apis.htmlMediaElementSetSinkId}
              @change=${(e: Event) => props.onGlobalSinkChange((e.target as HTMLSelectElement).value)}
            >
              ${observe(sinkOptionsView$)}
            </select>
          </label>
          <div class="dir-picker-controls">${observe(directoryView$)}</div>
        </div>
      </div>

      ${observe(transportError$)}
    </section>
  `;
});
