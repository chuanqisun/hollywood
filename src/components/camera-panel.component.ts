import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import {
  formatCameraModeLabel,
  getSupportedCameraDimensions,
  getSupportedCameraFps,
  parseCameraCapabilities,
  parseCameraDimensionRanges,
  type CameraControlKey,
} from "../core/camera-constraints";
import { createVideoBinding } from "../core/video-binding";
import { CameraAssistOverlay } from "./camera-assist-overlay.component";
import { IDENTITY_TRANSFORM, buildCssTransform, buildFfmpegFilter, computePreviewFitScale, rotateTransform, toggleFlipH, toggleFlipV } from "../core/transform";
import type {
  CameraSourceState,
  DeviceOption,
  PhotoCaptureEngine,
  PhotoFormat,
  PhotoSettingsInput,
  SourceEntry,
  TransformRecordMode,
  VideoTransform,
} from "../core/types";
import { component, observe, withEffect } from "../ui-kit";
import "./camera-panel.component.css";

const VIDEO_BITRATE_OPTIONS = [
  { label: "4 Mbps", value: 4_000_000 },
  { label: "8 Mbps", value: 8_000_000 },
  { label: "12 Mbps", value: 12_000_000 },
  { label: "20 Mbps", value: 20_000_000 },
  { label: "35 Mbps", value: 35_000_000 },
] as const;

export interface CameraPanelProps {
  readonly entry: SourceEntry;
  readonly cameras$: Observable<readonly DeviceOption[]>;
  readonly videoMimeTypes: readonly string[];
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onRename: (label: string) => void;
  readonly onSwitchDeviceOrPtz: (deviceId: string, requestPtz: boolean) => void;
  readonly onApplyDimensions: (width: number, height: number, frameRate?: number) => void;
  readonly onUpdateRecordingSettings: (patch: Partial<Pick<CameraSourceState, "videoMimeType" | "videoBitsPerSecond" | "pausePreviewOnRec">>) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onApplyControl: (key: CameraControlKey, value: string | number | boolean) => void;
  readonly onResetControls: () => void;
  readonly onUpdatePhotoConfig: (patch: Partial<Pick<CameraSourceState, "photoFormat" | "photoQuality" | "photoApplyTransform" | "photoEngine">>) => void;
  readonly onUpdatePhotoSettings: (patch: Partial<PhotoSettingsInput>) => void;
  readonly onSnapPhoto: (videoEl: HTMLVideoElement | null) => void;
}

export const CameraPanel = component((props: CameraPanelProps) => {
  const stageRef = createRef<HTMLDivElement>();
  const customWidthRef = createRef<HTMLInputElement>();
  const customHeightRef = createRef<HTMLInputElement>();
  const customFpsRef = createRef<HTMLSelectElement>();
  const isPreviewHovered$ = new BehaviorSubject<boolean>(false);

  const state$ = props.entry.state$ as Observable<CameraSourceState>;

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

  const deviceOptions$ = combineLatest([
    props.cameras$,
    state$.pipe(
      map((s) => s.deviceId),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(
      ([cameras, currentId]) => html`
        ${cameras.length === 0 ? html`<option value=${currentId}>Current camera</option>` : nothing}
        ${cameras.map((cam) => html`<option value=${cam.deviceId} ?selected=${cam.deviceId === currentId}>${cam.label}</option>`)}
      `,
    ),
  );

  const dimensionControls$ = state$.pipe(
    map((s) => ({ rawCaps: s.rawCapabilities, width: s.width, height: s.height, frameRate: s.frameRate })),
    distinctUntilChanged((a, b) => a.rawCaps === b.rawCaps && a.width === b.width && a.height === b.height && a.frameRate === b.frameRate),
    map(({ rawCaps, width, height, frameRate }) => {
      const presets = getSupportedCameraDimensions(rawCaps);
      const fpsOptions = getSupportedCameraFps(rawCaps);
      const ranges = parseCameraDimensionRanges(rawCaps);
      const currentKey = width && height ? `${width}x${height}` : "";
      const hasCurrentPreset = presets.some((p) => p.id === currentKey);

      const applyPreset = (id: string) => {
        const preset = presets.find((p) => p.id === id);
        if (!preset) return;
        const fpsVal = Number(customFpsRef.value?.value || 0) || frameRate || undefined;
        props.onApplyDimensions(preset.width, preset.height, fpsVal);
      };

      const applyCustom = () => {
        const w = Number(customWidthRef.value?.value || width);
        const h = Number(customHeightRef.value?.value || height);
        const fps = Number(customFpsRef.value?.value || 0) || undefined;
        if (w > 0 && h > 0) {
          props.onApplyDimensions(w, h, fps);
        }
      };

      return html`
        <div class="control-section">
          <div class="section-head">
            <span>Dimensions &amp; Frame Rate</span>
            ${
              ranges.width && ranges.height
                ? html`<span class="mono muted"
                    >Range: ${Math.round(ranges.width.min)}×${Math.round(ranges.height.min)} –
                    ${Math.round(ranges.width.max)}×${Math.round(ranges.height.max)}</span
                  >`
                : nothing
            }
          </div>

          <div class="inline-row">
            <label>
              Preset
              <select @change=${(e: Event) => applyPreset((e.target as HTMLSelectElement).value)}>
                ${!hasCurrentPreset && currentKey ? html`<option value=${currentKey} selected>${width}×${height} (Current)</option>` : nothing}
                ${presets.map((p) => html`<option value=${p.id} ?selected=${p.id === currentKey}>${p.label}</option>`)}
              </select>
            </label>

            <label>
              <abbr title="Frames Per Second">FPS</abbr>
              <select
                ${ref(customFpsRef)}
                @change=${(e: Event) => {
                  const fps = Number((e.target as HTMLSelectElement).value) || undefined;
                  if (width && height) props.onApplyDimensions(width, height, fps);
                }}
              >
                <option value="0" ?selected=${!frameRate}>Auto</option>
                ${fpsOptions.map((fps) => html`<option value=${String(fps)} ?selected=${frameRate === fps}>${fps}</option>`)}
              </select>
            </label>
          </div>

          <div class="inline-row">
            <label>
              Custom
              <input
                ${ref(customWidthRef)}
                class="dim-input mono"
                type="number"
                min=${String(ranges.width?.min ?? 160)}
                max=${String(ranges.width?.max ?? 7680)}
                .value=${String(width || 1920)}
              />
              ×
              <input
                ${ref(customHeightRef)}
                class="dim-input mono"
                type="number"
                min=${String(ranges.height?.min ?? 120)}
                max=${String(ranges.height?.max ?? 4320)}
                .value=${String(height || 1080)}
              />
            </label>
            <button type="button" @click=${applyCustom}>Apply</button>
          </div>
        </div>
      `;
    }),
  );

  const capabilitiesView$ = state$.pipe(
    map((s) => ({ rawCaps: s.rawCapabilities, controls: s.controls })),
    distinctUntilChanged((a, b) => a.rawCaps === b.rawCaps && a.controls === b.controls),
    map(({ rawCaps, controls }) => {
      const parsed = parseCameraCapabilities(rawCaps);
      const supported = parsed.filter((p) => p.supported);
      const unsupported = parsed.filter((p) => !p.supported);

      return html`
        <div class="control-section">
          <div class="section-head">
            <span>Camera Controls (${supported.length} supported)</span>
            ${supported.length > 0 ? html`<button type="button" @click=${props.onResetControls}>Reset Auto</button>` : nothing}
          </div>

          ${
            supported.length === 0
              ? html`<p class="muted">No advanced hardware camera controls exposed by this device/browser.</p>`
              : html`
                  <div class="controls-list">
                    ${supported.map((item) => {
                      const key = item.descriptor.key;
                      const cur = controls[key];
                      const labelNode = item.descriptor.tooltip
                        ? html`<abbr title=${item.descriptor.tooltip}>${item.descriptor.label}</abbr>`
                        : html`<span>${item.descriptor.label}</span>`;

                      if (item.descriptor.kind === "enum" && item.options) {
                        return html`
                          <label class="control-row">
                            ${labelNode}
                            <select @change=${(e: Event) => props.onApplyControl(key, (e.target as HTMLSelectElement).value)}>
                              ${item.options.map((opt) => html`<option value=${opt} ?selected=${cur === opt}>${formatCameraModeLabel(opt, item.options)}</option>`)}
                            </select>
                          </label>
                        `;
                      }

                      if (item.descriptor.kind === "range" && item.range) {
                        const numVal = typeof cur === "number" ? cur : item.range.min;
                        return html`
                          <label class="control-row">
                            ${labelNode}
                            <input
                              type="range"
                              min=${String(item.range.min)}
                              max=${String(item.range.max)}
                              step=${String(item.range.step)}
                              .value=${String(numVal)}
                              @input=${(e: Event) => props.onApplyControl(key, Number((e.target as HTMLInputElement).value))}
                            />
                            <span class="mono val">
                              ${numVal}${
                                item.descriptor.unit
                                  ? item.descriptor.unitTooltip
                                    ? html` <abbr title=${item.descriptor.unitTooltip}>${item.descriptor.unit}</abbr>`
                                    : ` ${item.descriptor.unit}`
                                  : ""
                              }
                            </span>
                          </label>
                        `;
                      }

                      return html`
                        <label class="control-row">
                          ${labelNode}
                          <input
                            type="checkbox"
                            .checked=${Boolean(cur)}
                            @change=${(e: Event) => props.onApplyControl(key, (e.target as HTMLInputElement).checked)}
                          />
                        </label>
                      `;
                    })}
                  </div>
                `
          }
          ${
            unsupported.length > 0
              ? html`
                  <details class="sub-details">
                    <summary>Unsupported by this camera (${unsupported.length})</summary>
                    <p class="muted mono">${unsupported.map((u) => u.descriptor.key).join(", ")}</p>
                  </details>
                `
              : nothing
          }
        </div>
      `;
    }),
  );

  const photoCapsView$ = state$.pipe(
    map((s) => ({ caps: s.photoCapabilities, photoSettings: s.photoSettings })),
    distinctUntilChanged((a, b) => a.caps === b.caps && a.photoSettings === b.photoSettings),
    map(({ caps, photoSettings }) => {
      if (!caps) return nothing;
      return html`
        <div class="inline-row">
          ${
            caps.fillLightMode && caps.fillLightMode.length > 0
              ? html`
                  <label>
                    Flash
                    <select @change=${(e: Event) => props.onUpdatePhotoSettings({ fillLightMode: (e.target as HTMLSelectElement).value })}>
                      <option value="">Default</option>
                      ${caps.fillLightMode.map((m) => html`<option value=${m} ?selected=${photoSettings.fillLightMode === m}>${m}</option>`)}
                    </select>
                  </label>
                `
              : nothing
          }
          ${
            caps.redEyeReduction === "controllable"
              ? html`
                  <label>
                    <input
                      type="checkbox"
                      .checked=${Boolean(photoSettings.redEyeReduction)}
                      @change=${(e: Event) => props.onUpdatePhotoSettings({ redEyeReduction: (e.target as HTMLInputElement).checked })}
                    />
                    Red-eye reduction
                  </label>
                `
              : nothing
          }
          ${caps.imageWidth && caps.imageHeight ? html`<span class="mono muted">Photo max: ${caps.imageWidth.max}×${caps.imageHeight.max}</span>` : nothing}
        </div>
      `;
    }),
  );

  const template = html`
    <div class="camera-panel">
      <div class="preview-col">
        <div class="preview-stage" ${ref(stageRef)} @pointerenter=${() => isPreviewHovered$.next(true)} @pointerleave=${() => isPreviewHovered$.next(false)}>
          <video ${ref(attachVideoRef)} autoplay playsinline muted ?hidden=${observe(previewPaused$)} style=${observe(previewTransformStyle$)}></video>
          <div class="paused-note mono" ?hidden=${observe(previewPaused$.pipe(map((s) => !s)))}>Preview paused while recording (stream active)</div>
          ${CameraAssistOverlay({
            entry: props.entry,
            getVideoElement: () => videoBinding.element$.value as HTMLVideoElement | null,
            getStageElement: () => stageRef.value ?? null,
            isHovered$: isPreviewHovered$,
            previewPaused$,
            onApplyControl: props.onApplyControl,
          })}
        </div>

        <div class="inline-row">
          <button
            type="button"
            title="Flip Horizontally"
            @click=${() => props.onSetTransform(toggleFlipH((props.entry.state$.value as CameraSourceState).transform))}
          >
            Flip H
          </button>
          <button
            type="button"
            title="Flip Vertically"
            @click=${() => props.onSetTransform(toggleFlipV((props.entry.state$.value as CameraSourceState).transform))}
          >
            Flip V
          </button>
          <button
            type="button"
            title="Rotate 90 degrees counter-clockwise"
            @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as CameraSourceState).transform, -90))}
          >
            -90°
          </button>
          <button
            type="button"
            title="Rotate 90 degrees clockwise"
            @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as CameraSourceState).transform, 90))}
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
        </div>

        <div class="mono muted note">${observe(ffmpegHint$)}</div>

        <div class="control-section">
          <div class="section-head"><span>Recording Options (This Camera)</span></div>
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
                <option value="raw">Raw stream + metadata</option>
                <option value="baked">Bake via canvas</option>
              </select>
            </label>

            <label title="Detach and pause this camera's preview playback during recording to minimize CPU/GPU overhead">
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
        </div>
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

          <label>
            Device
            <select
              @change=${(e: Event) => {
                const cur = props.entry.state$.value as CameraSourceState;
                props.onSwitchDeviceOrPtz((e.target as HTMLSelectElement).value, cur.requestPtz);
              }}
            >
              ${observe(deviceOptions$)}
            </select>
          </label>

          <label title="Pan-Tilt-Zoom: request camera permission to control optical or digital pan, tilt, and zoom">
            <input
              type="checkbox"
              .checked=${observe(
                state$.pipe(
                  map((s) => s.requestPtz),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => {
                const cur = props.entry.state$.value as CameraSourceState;
                props.onSwitchDeviceOrPtz(cur.deviceId, (e.target as HTMLInputElement).checked);
              }}
            />
            <abbr title="Pan-Tilt-Zoom: optical/digital camera movement controls">PTZ</abbr>
          </label>
        </div>

        ${observe(dimensionControls$)}

        <div class="control-section">
          <div class="section-head">
            <span>Still Photo</span>
            <button type="button" @click=${() => props.onSnapPhoto(videoBinding.element$.value as HTMLVideoElement | null)}>Snap Photo</button>
          </div>
          <div class="inline-row">
            <label>
              Engine
              <select
                .value=${observe(
                  state$.pipe(
                    map((s) => s.photoEngine),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onUpdatePhotoConfig({ photoEngine: (e.target as HTMLSelectElement).value as PhotoCaptureEngine })}
              >
                <option value="auto">Auto (Instant frame)</option>
                <option value="takePhoto">takePhoto()</option>
                <option value="grabFrame">grabFrame()</option>
                <option value="canvas">Canvas frame</option>
              </select>
            </label>

            <label>
              Format
              <select
                .value=${observe(
                  state$.pipe(
                    map((s) => s.photoFormat),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onUpdatePhotoConfig({ photoFormat: (e.target as HTMLSelectElement).value as PhotoFormat })}
              >
                <option value="image/jpeg" title="Joint Photographic Experts Group (fast, compact default for camera)">JPEG</option>
                <option value="image/png" title="Portable Network Graphics (lossless)">PNG</option>
                <option value="image/webp" title="Web Picture format">WebP</option>
              </select>
            </label>

            <label>
              <input
                type="checkbox"
                .checked=${observe(
                  state$.pipe(
                    map((s) => s.photoApplyTransform),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onUpdatePhotoConfig({ photoApplyTransform: (e.target as HTMLInputElement).checked })}
              />
              Apply flip/rotate
            </label>
          </div>
          ${observe(photoCapsView$)}
        </div>

        ${observe(capabilitiesView$)}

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
