import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import { buildCssTransform, computePreviewFitScale } from "../core/transform";
import type { PhotoFormat, ScreenSourceState, SourceEntry, TransformRecordMode, VideoContentHint, VideoTransform } from "../core/types";
import { createVideoBinding } from "../core/video-binding";
import { component, observe, withEffect } from "../ui-kit";
import { renderPreviewTransformBar } from "./preview-transform-bar";
import "./screen-panel.component.css";

const VIDEO_BITRATE_OPTIONS = [
  { label: "4 Mbps", value: 4_000_000 },
  { label: "8 Mbps", value: 8_000_000 },
  { label: "12 Mbps", value: 12_000_000 },
  { label: "20 Mbps", value: 20_000_000 },
  { label: "35 Mbps", value: 35_000_000 },
] as const;

export interface ScreenPanelProps {
  readonly entry: SourceEntry;
  readonly videoMimeTypes: readonly string[];
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onRename: (label: string) => void;
  readonly onRecapture: () => void;
  readonly onUpdateRecordingSettings: (
    patch: Partial<Pick<ScreenSourceState, "videoMimeType" | "videoBitsPerSecond" | "pausePreviewOnRec" | "photoFormat">>,
  ) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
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

  const transformBar$ = state$.pipe(
    map((s) => s.transform),
    distinctUntilChanged(),
    map((transform) => renderPreviewTransformBar(transform, props.onSetTransform)),
  );

  const previewTransformStyle$ = state$.pipe(
    map((s) => {
      const stage = stageRef.value;
      const fit = stage ? computePreviewFitScale(stage.clientWidth, stage.clientHeight, s.width || 16, s.height || 9, s.transform.rotation) : 1;
      return `transform: ${buildCssTransform(s.transform, fit)}`;
    }),
    distinctUntilChanged(),
  );

  const zoomControls$ = state$.pipe(
    map((s) => ({ canControlZoom: s.canControlZoom, zoomLevel: s.zoomLevel })),
    distinctUntilChanged((a, b) => a.canControlZoom === b.canControlZoom && a.zoomLevel === b.zoomLevel),
    map(({ canControlZoom, zoomLevel }) =>
      canControlZoom
        ? html`
            <div class="field-row">
              <span class="field-label">Tab Zoom</span>
              <div class="field-control">
                <button type="button" @click=${() => props.onZoom("out")}>-</button>
                <span class="mono muted">${zoomLevel !== null ? `${zoomLevel}%` : "—"}</span>
                <button type="button" @click=${() => props.onZoom("in")}>+</button>
                <button type="button" @click=${() => props.onZoom("reset")}>Reset</button>
              </div>
            </div>
          `
        : nothing,
    ),
  );

  const template = html`
    <div class="source-panel screen-panel">
      <div class="panel-preview-col">
        <div class="preview-stage" ${ref(stageRef)}>
          <video ${ref(attachVideoRef)} autoplay playsinline muted ?hidden=${observe(previewPaused$)} style=${observe(previewTransformStyle$)}></video>
          <div class="paused-note mono" ?hidden=${observe(previewPaused$.pipe(map((s) => !s)))}>Preview paused while recording</div>
          ${observe(transformBar$)}
        </div>
      </div>

      <div class="panel-controls-col">
        <div class="form-group">
          <div class="field-row">
            <span class="field-label">Name</span>
            <div class="field-control">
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
              <button type="button" @click=${props.onRecapture}>Change Screen</button>
            </div>
          </div>
          ${observe(zoomControls$)}
        </div>

        <div class="form-group">
          <div class="group-head">
            <span>Recording</span>
          </div>

          <div class="field-row">
            <span class="field-label">Codec &amp; Rate</span>
            <div class="field-control">
              <select
                aria-label="Video codec"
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

              <select
                aria-label="Video bitrate"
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
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Optimization</span>
            <div class="field-control">
              <select
                aria-label="Content hint"
                title="Hints to the video encoder whether to prioritize crisp text and fine detail or smoother motion"
                .value=${observe(
                  state$.pipe(
                    map((s) => s.contentHint),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onSetContentHint((e.target as HTMLSelectElement).value as VideoContentHint)}
              >
                <option value="">Auto</option>
                <option value="text">Text &amp; code</option>
                <option value="detail">Fine detail</option>
                <option value="motion">Smooth motion</option>
              </select>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Transform</span>
            <div class="field-control">
              <select
                aria-label="Transform handling"
                title="How preview flip/rotate is recorded: Save in metadata records the raw stream at zero extra overhead and stores transform info in session metadata; Bake into video permanently renders flip/rotate into the video pixels"
                .value=${observe(
                  state$.pipe(
                    map((s) => s.transformMode),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onSetTransformMode((e.target as HTMLSelectElement).value as TransformRecordMode)}
              >
                <option value="raw">Save in metadata</option>
                <option value="baked">Bake into video</option>
              </select>

              <label class="check-label" title="Pause this screen's preview playback during recording to minimize CPU/GPU overhead">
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
                Pause preview while recording
              </label>
            </div>
          </div>
        </div>

        <div class="form-group">
          <div class="group-head">
            <span>Snapshot</span>
            <button type="button" @click=${() => props.onSnapFrame(videoBinding.element$.value as HTMLVideoElement | null)}>Snap Frame</button>
          </div>

          <div class="field-row">
            <span class="field-label">Format</span>
            <div class="field-control">
              <select
                aria-label="Snapshot image format"
                .value=${observe(
                  state$.pipe(
                    map((s) => s.photoFormat),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onUpdateRecordingSettings({ photoFormat: (e.target as HTMLSelectElement).value as PhotoFormat })}
              >
                <option value="image/png">PNG (Lossless)</option>
                <option value="image/webp">WebP</option>
                <option value="image/jpeg">JPEG</option>
              </select>
            </div>
          </div>
        </div>

        <details class="sub-details">
          <summary>Technical Details</summary>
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
