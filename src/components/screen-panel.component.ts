import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import { createVideoBinding } from "../core/video-binding";
import { IDENTITY_TRANSFORM, buildCssTransform, buildFfmpegFilter, computePreviewFitScale, rotateTransform, toggleFlipH, toggleFlipV } from "../core/transform";
import type {
  AudioRecordEngine,
  ScreenAudioMode,
  ScreenCaptureOptionsInput,
  ScreenSourceState,
  SourceEntry,
  TransformRecordMode,
  VideoContentHint,
  VideoTransform,
} from "../core/types";
import { component, observe, withEffect } from "../ui-kit";
import "./screen-panel.component.css";

const VIDEO_BITRATE_OPTIONS = [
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

export interface ScreenPanelProps {
  readonly entry: SourceEntry;
  readonly videoMimeTypes: readonly string[];
  readonly audioMimeTypes: readonly string[];
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onRename: (label: string) => void;
  readonly onUpdateCaptureOptions: (patch: Partial<ScreenCaptureOptionsInput>) => void;
  readonly onRecapture: () => void;
  readonly onUpdateRecordingSettings: (
    patch: Partial<
      Pick<ScreenSourceState, "videoMimeType" | "videoBitsPerSecond" | "audioEngine" | "audioMimeType" | "audioBitsPerSecond" | "pausePreviewOnRec">
    >,
  ) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onSetAudioMode: (mode: ScreenAudioMode) => void;
  readonly onSetContentHint: (hint: VideoContentHint) => void;
  readonly onZoom: (action: "in" | "out" | "reset") => void;
  readonly onSnapFrame: (videoEl: HTMLVideoElement | null) => void;
}

export const ScreenPanel = component((props: ScreenPanelProps) => {
  const stageRef = createRef<HTMLDivElement>();
  const state$ = props.entry.state$ as Observable<ScreenSourceState>;

  const previewPaused$ = combineLatest([
    props.isRecordingOrPaused$,
    state$.pipe(
      map((s) => s.pausePreviewOnRec),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(([rec, pauseOnRec]) => rec && pauseOnRec),
    distinctUntilChanged(),
  );

  const videoBinding = createVideoBinding(props.entry.stream$, previewPaused$);
  const attachVideoRef = (el: Element | undefined) => videoBinding.attach(el instanceof HTMLVideoElement ? el : null);

  const transform$ = state$.pipe(
    map((s) => s.transform),
    distinctUntilChanged(),
  );

  const previewTransformStyle$ = state$.pipe(
    map((s) => {
      const stage = stageRef.value;
      const fit = stage ? computePreviewFitScale(stage.clientWidth, stage.clientHeight, s.width || 16, s.height || 9, s.transform.rotation) : 1;
      return `transform: ${buildCssTransform(s.transform, fit)}`;
    }),
    distinctUntilChanged(),
  );

  const ffmpegHint$ = state$.pipe(
    map((s) => {
      if (s.transformMode === "baked") return "Baked into recorded stream";
      const ff = buildFfmpegFilter(s.transform);
      return ff ? `Raw stream · post: ffmpeg -vf "${ff}"` : "Raw unmodified stream";
    }),
    distinctUntilChanged(),
  );

  const zoomControls$ = state$.pipe(
    map((s) => ({ canControlZoom: s.canControlZoom, zoomLevel: s.zoomLevel })),
    distinctUntilChanged((a, b) => a.canControlZoom === b.canControlZoom && a.zoomLevel === b.zoomLevel),
    map(({ canControlZoom, zoomLevel }) =>
      canControlZoom
        ? html`
            <div class="inline-row">
              <span>Tab Zoom (${zoomLevel !== null ? `${zoomLevel}%` : "—"})</span>
              <button type="button" @click=${() => props.onZoom("out")}>-</button>
              <button type="button" @click=${() => props.onZoom("reset")}>Reset</button>
              <button type="button" @click=${() => props.onZoom("in")}>+</button>
            </div>
          `
        : nothing,
    ),
  );

  const splitAudioFormatView$ = state$.pipe(
    map((s) => ({ show: s.hasAudioTrack && s.audioMode === "split", engine: s.audioEngine, mime: s.audioMimeType, bps: s.audioBitsPerSecond })),
    distinctUntilChanged((a, b) => a.show === b.show && a.engine === b.engine && a.mime === b.mime && a.bps === b.bps),
    map(({ show, engine, mime, bps }) =>
      !show
        ? nothing
        : html`
            <div class="inline-row">
              <label>
                Split audio format
                <select
                  .value=${engine}
                  @change=${(e: Event) => props.onUpdateRecordingSettings({ audioEngine: (e.target as HTMLSelectElement).value as AudioRecordEngine })}
                >
                  <option value="wav-16">Lossless WAV (16-bit PCM)</option>
                  <option value="wav-32f">Lossless WAV (32-bit float)</option>
                  <option value="media-recorder">Compressed (MediaRecorder)</option>
                </select>
              </label>
              ${
                engine === "media-recorder"
                  ? html`
                      <label>
                        Codec
                        <select
                          .value=${mime}
                          @change=${(e: Event) => props.onUpdateRecordingSettings({ audioMimeType: (e.target as HTMLSelectElement).value })}
                        >
                          ${
                            props.audioMimeTypes.length === 0
                              ? html`<option value="">Browser default</option>`
                              : props.audioMimeTypes.map((m) => html`<option value=${m}>${m}</option>`)
                          }
                        </select>
                      </label>
                      <label>
                        Bitrate (<abbr title="Kilobits per second">kbps</abbr>)
                        <select
                          .value=${String(bps)}
                          @change=${(e: Event) => props.onUpdateRecordingSettings({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
                        >
                          ${AUDIO_BITRATE_OPTIONS.map((o) => html`<option value=${String(o.value)}>${o.label}</option>`)}
                        </select>
                      </label>
                    `
                  : nothing
              }
            </div>
          `,
    ),
  );

  const captureOpts$ = state$.pipe(
    map((s) => s.captureOptions),
    distinctUntilChanged(),
  );

  const template = html`
    <div class="screen-panel">
      <div class="preview-col">
        <div class="preview-stage" ${ref(stageRef)}>
          <video ${ref(attachVideoRef)} autoplay playsinline muted ?hidden=${observe(previewPaused$)} style=${observe(previewTransformStyle$)}></video>
          <div class="paused-note mono" ?hidden=${observe(previewPaused$.pipe(map((s) => !s)))}>Preview paused while recording (stream active)</div>
        </div>

        <div class="inline-row">
          <button
            type="button"
            title="Flip Horizontally"
            @click=${() => props.onSetTransform(toggleFlipH((props.entry.state$.value as ScreenSourceState).transform))}
          >
            Flip H
          </button>
          <button
            type="button"
            title="Flip Vertically"
            @click=${() => props.onSetTransform(toggleFlipV((props.entry.state$.value as ScreenSourceState).transform))}
          >
            Flip V
          </button>
          <button
            type="button"
            title="Rotate 90 degrees counter-clockwise"
            @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as ScreenSourceState).transform, -90))}
          >
            -90°
          </button>
          <button
            type="button"
            title="Rotate 90 degrees clockwise"
            @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as ScreenSourceState).transform, 90))}
          >
            +90°
          </button>
          <button
            type="button"
            ?disabled=${observe(transform$.pipe(map((t) => !t.flipH && !t.flipV && t.rotation === 0)))}
            @click=${() => props.onSetTransform(IDENTITY_TRANSFORM)}
          >
            Reset
          </button>
          <button type="button" @click=${() => props.onSnapFrame(videoBinding.element$.value as HTMLVideoElement | null)}>Snap Frame</button>
        </div>

        <div class="mono muted note">${observe(ffmpegHint$)}</div>
      </div>

      <div class="controls-col">
        <div class="inline-row">
          <label>
            Name
            <input
              type="text"
              .value=${observe(
                state$.pipe(
                  map((s) => s.label),
                  distinctUntilChanged(),
                ),
              )}
              @input=${(e: Event) => props.onRename((e.target as HTMLInputElement).value)}
            />
          </label>
          <button type="button" @click=${props.onRecapture}>Change Screen / Re-pick</button>
        </div>

        <div class="inline-row">
          <label>
            Content hint
            <select
              .value=${observe(
                state$.pipe(
                  map((s) => s.contentHint),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onSetContentHint((e.target as HTMLSelectElement).value as VideoContentHint)}
            >
              <option value="">Auto</option>
              <option value="text">Text (crisp UI/code)</option>
              <option value="detail">Detail</option>
              <option value="motion">Motion (video/animation)</option>
            </select>
          </label>

          <label>
            Transform
            <select
              .value=${observe(
                state$.pipe(
                  map((s) => s.transformMode),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onSetTransformMode((e.target as HTMLSelectElement).value as TransformRecordMode)}
            >
              <option value="raw">Raw + metadata</option>
              <option value="baked">Bake via canvas</option>
            </select>
          </label>
        </div>

        <div class="inline-row">
          <label>
            Codec
            <select
              .value=${observe(
                state$.pipe(
                  map((s) => s.videoMimeType),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onUpdateRecordingSettings({ videoMimeType: (e.target as HTMLSelectElement).value })}
            >
              ${
                props.videoMimeTypes.length === 0
                  ? html`<option value="">Browser default</option>`
                  : props.videoMimeTypes.map((mime) => html`<option value=${mime}>${mime}</option>`)
              }
            </select>
          </label>

          <label>
            Bitrate (<abbr title="Megabits per second">Mbps</abbr>)
            <select
              .value=${observe(
                state$.pipe(
                  map((s) => String(s.videoBitsPerSecond)),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onUpdateRecordingSettings({ videoBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
            >
              ${VIDEO_BITRATE_OPTIONS.map((opt) => html`<option value=${String(opt.value)}>${opt.label}</option>`)}
            </select>
          </label>

          <label title="Detach and pause this screen's preview playback during recording to minimize CPU/GPU overhead">
            <input
              type="checkbox"
              .checked=${observe(
                state$.pipe(
                  map((s) => s.pausePreviewOnRec),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onUpdateRecordingSettings({ pausePreviewOnRec: (e.target as HTMLInputElement).checked })}
            />
            Pause preview on rec
          </label>
        </div>

        <div class="inline-row">
          <label>
            Captured audio
            <select
              ?disabled=${observe(
                state$.pipe(
                  map((s) => !s.hasAudioTrack),
                  distinctUntilChanged(),
                ),
              )}
              .value=${observe(
                state$.pipe(
                  map((s) => s.audioMode),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => props.onSetAudioMode((e.target as HTMLSelectElement).value as ScreenAudioMode)}
            >
              <option value="split">Split (separate video + audio files)</option>
              <option value="muxed">Muxed (single file)</option>
              <option value="video-only">Video only (drop audio)</option>
            </select>
          </label>
          <span class="mono muted"
            >${observe(
              state$.pipe(
                map((s) => (s.hasAudioTrack ? "Audio track present" : "No audio track shared")),
                distinctUntilChanged(),
              ),
            )}</span
          >
        </div>

        ${observe(splitAudioFormatView$)} ${observe(zoomControls$)}

        <details class="sub-details">
          <summary>Capture Picker Options (for Re-pick)</summary>
          <div class="inline-row">
            <label>
              Surface
              <select
                .value=${observe(captureOpts$.pipe(map((o) => o.displaySurface)))}
                @change=${(e: Event) =>
                  props.onUpdateCaptureOptions({ displaySurface: (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["displaySurface"] })}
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
                .value=${observe(captureOpts$.pipe(map((o) => o.cursor)))}
                @change=${(e: Event) => props.onUpdateCaptureOptions({ cursor: (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["cursor"] })}
              >
                <option value="always">Always</option>
                <option value="motion">Motion</option>
                <option value="never">Never</option>
              </select>
            </label>

            <label>
              Window audio
              <select
                .value=${observe(captureOpts$.pipe(map((o) => o.windowAudio)))}
                @change=${(e: Event) =>
                  props.onUpdateCaptureOptions({ windowAudio: (e.target as HTMLSelectElement).value as ScreenCaptureOptionsInput["windowAudio"] })}
              >
                <option value="window">Window</option>
                <option value="system">System</option>
                <option value="exclude">Exclude</option>
              </select>
            </label>

            <label>
              <input
                type="checkbox"
                .checked=${observe(captureOpts$.pipe(map((o) => o.requestAudio)))}
                @change=${(e: Event) => props.onUpdateCaptureOptions({ requestAudio: (e.target as HTMLInputElement).checked })}
              />
              Request audio
            </label>

            <label title="Filter out audio originating from this recorder page itself to prevent echo loops">
              <input
                type="checkbox"
                .checked=${observe(captureOpts$.pipe(map((o) => o.restrictOwnAudio)))}
                @change=${(e: Event) => props.onUpdateCaptureOptions({ restrictOwnAudio: (e.target as HTMLInputElement).checked })}
              />
              Restrict own audio
            </label>

            <label title="Mute local speaker playback of the captured tab while recording">
              <input
                type="checkbox"
                .checked=${observe(captureOpts$.pipe(map((o) => o.suppressLocalAudioPlayback)))}
                @change=${(e: Event) => props.onUpdateCaptureOptions({ suppressLocalAudioPlayback: (e.target as HTMLInputElement).checked })}
              />
              Suppress local playback
            </label>

            <button type="button" @click=${props.onRecapture}>Re-pick with Options</button>
          </div>
        </details>

        <details class="sub-details">
          <summary>Raw Track Settings &amp; Capabilities</summary>
          <pre class="mono raw-json">
${observe(
  state$.pipe(
    map((s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities })),
    distinctUntilChanged((a, b) => a.settings === b.settings && a.capabilities === b.capabilities),
    map((obj) => JSON.stringify(obj, null, 2)),
  ),
)}</pre>
        </details>
      </div>
    </div>
  `;

  return withEffect(template, videoBinding.effect$);
});
