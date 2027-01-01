import { html, nothing } from "lit-html";
import { combineLatest, map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import { formatDurationMs } from "./manifest";
import "./transport-bar.component.css";
import { BITRATE_PRESETS, TIMESLICE_PRESETS, type CapabilityReport, type RecorderConfig, type SessionStatus } from "./types";

export interface TransportBarProps {
  readonly sessionStatus$: Observable<SessionStatus>;
  readonly elapsedMs$: Observable<number>;
  readonly armedLiveCount$: Observable<number>;
  readonly recorderConfig$: Observable<RecorderConfig>;
  readonly outputFolderName$: Observable<string | null>;
  readonly capabilities: CapabilityReport;
  readonly onRecordAll: () => void;
  readonly onTogglePause: () => void;
  readonly onStopAll: () => void;
  readonly onUpdateRecorderConfig: (patch: Partial<RecorderConfig>) => void;
  readonly onPickOutputFolder: () => void;
  readonly onClearOutputFolder: () => void;
}

export const TransportBar = component((props: TransportBarProps) => {
  const supportedVideoCodecs = props.capabilities.videoCodecs.filter((c) => c.supported);
  const supportedAudioCodecs = props.capabilities.audioCodecs.filter((c) => c.supported);

  const isIdle$ = props.sessionStatus$.pipe(map((s) => s === "idle"));
  const isRecordingOrPaused$ = props.sessionStatus$.pipe(map((s) => s !== "idle"));
  const canStart$ = combineLatest([props.sessionStatus$, props.armedLiveCount$]).pipe(map(([status, armedCount]) => status === "idle" && armedCount > 0));
  const recordLabel$ = props.armedLiveCount$.pipe(map((count) => `● Record All Armed (${count})`));
  const pauseLabel$ = props.sessionStatus$.pipe(map((s) => (s === "paused" ? "▶ Resume All" : "⏸ Pause All")));
  const statusBadgeText$ = props.sessionStatus$.pipe(map((s) => (s === "recording" ? "REC" : s === "paused" ? "PAUSED" : "IDLE")));
  const statusBadgeClass$ = props.sessionStatus$.pipe(map((s) => `status-badge is-${s}`));
  const formattedTime$ = props.elapsedMs$.pipe(map((ms) => formatDurationMs(ms)));

  const videoMime$ = props.recorderConfig$.pipe(map((c) => c.videoMimeType));
  const audioMime$ = props.recorderConfig$.pipe(map((c) => c.audioMimeType));
  const bitrate$ = props.recorderConfig$.pipe(map((c) => String(c.videoBitsPerSecond)));
  const timeslice$ = props.recorderConfig$.pipe(map((c) => String(c.timesliceMs)));

  const folderControls$ = combineLatest([props.outputFolderName$, isRecordingOrPaused$]).pipe(
    map(([folderName, busy]) =>
      folderName
        ? html`
            <span class="folder-pill" title="Direct streaming to disk enabled">Folder: <code>${folderName}</code></span>
            <button ?disabled=${busy} @click=${() => props.onClearOutputFolder()}>Clear</button>
          `
        : nothing,
    ),
  );

  return html`
    <section class="transport-bar">
      <div class="transport-controls">
        <button class="btn-record" ?disabled=${observe(canStart$.pipe(map((ok) => !ok)))} @click=${() => props.onRecordAll()}>${observe(recordLabel$)}</button>
        <button ?disabled=${observe(isIdle$)} @click=${() => props.onTogglePause()}>${observe(pauseLabel$)}</button>
        <button class="btn-stop" ?disabled=${observe(isIdle$)} @click=${() => props.onStopAll()}>■ Stop All</button>

        <span class=${observe(statusBadgeClass$)}>${observe(statusBadgeText$)}</span>
        <span class="timer" aria-label="Elapsed recording time">${observe(formattedTime$)}</span>
      </div>

      <div class="recorder-settings">
        <label title="Video + Muxed MediaRecorder MIME type">
          <span>Codec</span>
          <select
            .value=${observe(videoMime$)}
            ?disabled=${observe(isRecordingOrPaused$)}
            @change=${(e: Event) => props.onUpdateRecorderConfig({ videoMimeType: (e.target as HTMLSelectElement).value })}
          >
            ${
              supportedVideoCodecs.length === 0
                ? html`<option value="">Browser Default</option>`
                : supportedVideoCodecs.map((codec) => html`<option value=${codec.mimeType}>${codec.label}</option>`)
            }
          </select>
        </label>

        ${
          supportedAudioCodecs.length > 0
            ? html`
                <label title="Split-mode audio-only MIME type">
                  <span>Split Audio</span>
                  <select
                    .value=${observe(audioMime$)}
                    ?disabled=${observe(isRecordingOrPaused$)}
                    @change=${(e: Event) => props.onUpdateRecorderConfig({ audioMimeType: (e.target as HTMLSelectElement).value })}
                  >
                    ${supportedAudioCodecs.map((codec) => html`<option value=${codec.mimeType}>${codec.label}</option>`)}
                  </select>
                </label>
              `
            : nothing
        }

        <label title="Target video bitrate per surface">
          <span>Bitrate</span>
          <select
            .value=${observe(bitrate$)}
            ?disabled=${observe(isRecordingOrPaused$)}
            @change=${(e: Event) => props.onUpdateRecorderConfig({ videoBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
          >
            ${BITRATE_PRESETS.map((preset) => html`<option value=${String(preset.value)}>${preset.label}</option>`)}
          </select>
        </label>

        <label title="MediaRecorder chunk timeslice interval">
          <span>Timeslice</span>
          <select
            .value=${observe(timeslice$)}
            ?disabled=${observe(isRecordingOrPaused$)}
            @change=${(e: Event) => props.onUpdateRecorderConfig({ timesliceMs: Number((e.target as HTMLSelectElement).value) })}
          >
            ${TIMESLICE_PRESETS.map((preset) => html`<option value=${String(preset.value)}>${preset.label}</option>`)}
          </select>
        </label>

        <div class="folder-group">
          <button
            ?disabled=${observe(isRecordingOrPaused$.pipe(map((busy) => busy || !props.capabilities.showDirectoryPicker)))}
            @click=${() => props.onPickOutputFolder()}
            title=${
              props.capabilities.showDirectoryPicker
                ? "Stream chunks directly to local disk folder + save session-manifest.json"
                : "window.showDirectoryPicker is not supported in this browser"
            }
          >
            Choose Output Folder
          </button>
          ${observe(folderControls$)}
        </div>
      </div>
    </section>
  `;
});
