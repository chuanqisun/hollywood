import { html, nothing } from "lit-html";
import { combineLatest, map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import type { CodecSupportEntry } from "./api-probe";
import { TIMESLICE_PRESETS, VIDEO_BITRATE_PRESETS, type MasterRecordingStatus, type RecordingSettings } from "./camera-types";
import { formatDuration } from "./session-manifest";
import "./transport-bar.component.css";

export interface TransportBarProps {
  readonly recordingStatus$: Observable<MasterRecordingStatus>;
  readonly elapsedMs$: Observable<number>;
  readonly armedCount$: Observable<number>;
  readonly totalCameras$: Observable<number>;
  readonly settings$: Observable<RecordingSettings>;
  readonly supportedCodecs$: Observable<readonly CodecSupportEntry[]>;
  readonly folderName$: Observable<string | null>;
  readonly supportsFolderPicker$: Observable<boolean>;
  readonly onStart: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onStop: () => void;
  readonly onChangeMimeType: (mimeType: string) => void;
  readonly onChangeBitrate: (bps: number) => void;
  readonly onChangeTimeslice: (ms: number) => void;
  readonly onPickFolder: () => void;
  readonly onClearFolder: () => void;
}

export const TransportBar = component((props: TransportBarProps) => {
  const isLocked$ = props.recordingStatus$.pipe(map((s) => s !== "idle"));

  const canRecord$ = combineLatest([props.recordingStatus$, props.armedCount$]).pipe(map(([status, armed]) => status === "idle" && armed > 0));

  const canPauseOrResume$ = props.recordingStatus$.pipe(map((s) => s === "recording" || s === "paused"));
  const isPaused$ = props.recordingStatus$.pipe(map((s) => s === "paused"));

  const canStop$ = props.recordingStatus$.pipe(map((s) => s === "recording" || s === "paused"));

  const statusBadge$ = combineLatest([props.recordingStatus$, props.armedCount$, props.totalCameras$]).pipe(
    map(([status, armed, total]) => {
      if (status === "recording") return html`<span class="status-pill is-recording">REC</span>`;
      if (status === "paused") return html`<span class="status-pill is-paused">PAUSED</span>`;
      if (status === "stopping") return html`<span class="status-pill is-paused">STOPPING…</span>`;
      return html`<span class="status-pill">${armed}/${total} armed</span>`;
    }),
  );

  const timerText$ = props.elapsedMs$.pipe(map((ms) => formatDuration(ms)));

  const codecOptions$ = combineLatest([props.supportedCodecs$, props.settings$]).pipe(
    map(([codecs, settings]) => {
      if (codecs.length === 0) {
        return html`<option value="">Browser default codec</option>`;
      }
      return codecs.map(
        (codec) => html` <option value=${codec.mimeType} ?selected=${settings.mimeType === codec.mimeType}>${codec.label} (${codec.mimeType})</option> `,
      );
    }),
  );

  const bitrateValue$ = props.settings$.pipe(map((s) => String(s.videoBitsPerSecond)));
  const timesliceValue$ = props.settings$.pipe(map((s) => String(s.timesliceMs)));

  const folderControls$ = combineLatest([props.supportsFolderPicker$, props.folderName$, isLocked$]).pipe(
    map(([supported, folderName, locked]) => {
      if (!supported) {
        return html`<span class="folder-hint" title="File System Access API (showDirectoryPicker) not supported in this browser">Storage: In-memory</span>`;
      }
      return html`
        <div class="folder-group">
          <button type="button" ?disabled=${locked} @click=${props.onPickFolder}>${folderName ? `Folder: ${folderName}` : "Stream to Folder…"}</button>
          ${
            folderName
              ? html`<button
                  type="button"
                  class="clear-folder-btn"
                  ?disabled=${locked}
                  @click=${props.onClearFolder}
                  title="Switch back to in-memory recording"
                >
                  ×
                </button>`
              : nothing
          }
        </div>
      `;
    }),
  );

  return html`
    <section class="transport-bar" aria-label="Master recording transport">
      <div class="transport-actions">
        <button type="button" class="rec-btn" ?disabled=${observe(canRecord$.pipe(map((ok) => !ok)))} @click=${props.onStart}>● Record Armed</button>

        <button
          type="button"
          ?disabled=${observe(canPauseOrResume$.pipe(map((ok) => !ok)))}
          @click=${props.onPause}
          style=${observe(isPaused$.pipe(map((p) => (p ? "display:none" : ""))))}
        >
          ❚❚ Pause All
        </button>

        <button
          type="button"
          ?disabled=${observe(canPauseOrResume$.pipe(map((ok) => !ok)))}
          @click=${props.onResume}
          style=${observe(isPaused$.pipe(map((p) => (p ? "" : "display:none"))))}
        >
          ▶ Resume All
        </button>

        <button type="button" class="stop-btn" ?disabled=${observe(canStop$.pipe(map((ok) => !ok)))} @click=${props.onStop}>■ Stop All</button>

        <span class="elapsed-timer">${observe(timerText$)}</span>
        ${observe(statusBadge$)}
      </div>

      <div class="transport-settings">
        <label class="field">
          <span>Codec</span>
          <select ?disabled=${observe(isLocked$)} @change=${(e: Event) => props.onChangeMimeType((e.target as HTMLSelectElement).value)}>
            ${observe(codecOptions$)}
          </select>
        </label>

        <label class="field">
          <span>Bitrate</span>
          <select
            .value=${observe(bitrateValue$)}
            ?disabled=${observe(isLocked$)}
            @change=${(e: Event) => props.onChangeBitrate(Number((e.target as HTMLSelectElement).value))}
          >
            ${VIDEO_BITRATE_PRESETS.map((p) => html`<option value=${String(p.bps)}>${p.label}</option>`)}
          </select>
        </label>

        <label class="field">
          <span>Chunk</span>
          <select
            .value=${observe(timesliceValue$)}
            ?disabled=${observe(isLocked$)}
            @change=${(e: Event) => props.onChangeTimeslice(Number((e.target as HTMLSelectElement).value))}
          >
            ${TIMESLICE_PRESETS.map((p) => html`<option value=${String(p.ms)}>${p.label}</option>`)}
          </select>
        </label>

        ${observe(folderControls$)}
      </div>
    </section>
  `;
});
