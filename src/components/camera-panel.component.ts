import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, map, Observable, tap } from "rxjs";
import { VIDEO_FORMAT_PRESETS, parseCameraCapabilities, type CameraControlKey } from "../core/camera-constraints";
import { IDENTITY_TRANSFORM, buildCssTransform, buildFfmpegFilter, computePreviewFitScale, rotateTransform, toggleFlipH, toggleFlipV } from "../core/transform";
import type { CameraSourceState, PhotoCaptureEngine, PhotoFormat, PhotoSettingsInput, SourceEntry, TransformRecordMode, VideoTransform } from "../core/types";
import { component, observe, withEffect } from "../ui-kit";
import "./camera-panel.component.css";

export interface CameraPanelProps {
  readonly entry: SourceEntry;
  readonly previewSuspended$: Observable<boolean>;
  readonly onRename: (label: string) => void;
  readonly onSetTransform: (transform: VideoTransform) => void;
  readonly onSetTransformMode: (mode: TransformRecordMode) => void;
  readonly onSetFormatPreset: (presetId: string) => void;
  readonly onApplyControl: (key: CameraControlKey, value: string | number | boolean) => void;
  readonly onResetControls: () => void;
  readonly onUpdatePhotoConfig: (patch: Partial<Pick<CameraSourceState, "photoFormat" | "photoQuality" | "photoApplyTransform" | "photoEngine">>) => void;
  readonly onUpdatePhotoSettings: (patch: Partial<PhotoSettingsInput>) => void;
  readonly onSnapPhoto: (videoEl: HTMLVideoElement | null) => void;
}

export const CameraPanel = component((props: CameraPanelProps) => {
  const videoRef = createRef<HTMLVideoElement>();
  const stageRef = createRef<HTMLDivElement>();

  const state$ = props.entry.state$ as Observable<CameraSourceState>;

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

                      if (item.descriptor.kind === "enum" && item.options) {
                        return html`
                          <label class="control-row">
                            <span>${item.descriptor.label}</span>
                            <select @change=${(e: Event) => props.onApplyControl(key, (e.target as HTMLSelectElement).value)}>
                              ${item.options.map((opt) => html`<option value=${opt} ?selected=${cur === opt}>${opt}</option>`)}
                            </select>
                          </label>
                        `;
                      }

                      if (item.descriptor.kind === "range" && item.range) {
                        const numVal = typeof cur === "number" ? cur : item.range.min;
                        return html`
                          <label class="control-row">
                            <span>${item.descriptor.label}</span>
                            <input
                              type="range"
                              min=${String(item.range.min)}
                              max=${String(item.range.max)}
                              step=${String(item.range.step)}
                              .value=${String(numVal)}
                              @input=${(e: Event) => props.onApplyControl(key, Number((e.target as HTMLInputElement).value))}
                            />
                            <span class="mono val">${numVal}${item.descriptor.unit ? ` ${item.descriptor.unit}` : ""}</span>
                          </label>
                        `;
                      }

                      return html`
                        <label class="control-row">
                          <span>${item.descriptor.label}</span>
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

  const videoSyncEffect$ = combineLatest([props.previewSuspended$]).pipe(
    tap(([suspended]) => {
      const el = videoRef.value;
      if (!el) return;
      if (el.srcObject !== props.entry.stream) {
        el.srcObject = props.entry.stream;
      }
      if (suspended) {
        el.pause();
      } else {
        void el.play().catch(() => {});
      }
    }),
  );

  const mountEffect$ = new Observable<void>(() => {
    const el = videoRef.value;
    if (el) {
      el.srcObject = props.entry.stream;
      void el.play().catch(() => {});
    }
    return () => {
      const cur = videoRef.value;
      if (cur) {
        cur.pause();
        cur.srcObject = null;
      }
    };
  });

  const template = html`
    <div class="camera-panel">
      <div class="preview-col">
        <div class="preview-stage" ${ref(stageRef)}>
          <video ${ref(videoRef)} autoplay playsinline muted ?hidden=${observe(props.previewSuspended$)} style=${observe(previewTransformStyle$)}></video>
          <div class="paused-note mono" ?hidden=${observe(props.previewSuspended$.pipe(map((s) => !s)))}>Preview paused while recording (stream active)</div>
        </div>

        <div class="inline-row">
          <button type="button" @click=${() => props.onSetTransform(toggleFlipH((props.entry.state$.value as CameraSourceState).transform))}>Flip H</button>
          <button type="button" @click=${() => props.onSetTransform(toggleFlipV((props.entry.state$.value as CameraSourceState).transform))}>Flip V</button>
          <button type="button" @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as CameraSourceState).transform, -90))}>
            -90°
          </button>
          <button type="button" @click=${() => props.onSetTransform(rotateTransform((props.entry.state$.value as CameraSourceState).transform, 90))}>
            +90°
          </button>
          <button
            type="button"
            ?disabled=${observe(transform$.pipe(map((t) => !t.flipH && !t.flipV && t.rotation === 0)))}
            @click=${() => props.onSetTransform(IDENTITY_TRANSFORM)}
          >
            Reset
          </button>

          <select
            .value=${observe(state$.pipe(map((s) => s.transformMode)))}
            @change=${(e: Event) => props.onSetTransformMode((e.target as HTMLSelectElement).value as TransformRecordMode)}
          >
            <option value="raw">Record: Raw + metadata</option>
            <option value="baked">Record: Bake transform</option>
          </select>
        </div>

        <div class="mono muted note">${observe(ffmpegHint$)}</div>
      </div>

      <div class="controls-col">
        <div class="inline-row">
          <label>
            Name
            <input
              type="text"
              .value=${observe(state$.pipe(map((s) => s.label)))}
              @input=${(e: Event) => props.onRename((e.target as HTMLInputElement).value)}
            />
          </label>

          <label>
            Format
            <select
              .value=${observe(state$.pipe(map((s) => s.formatPresetId)))}
              @change=${(e: Event) => props.onSetFormatPreset((e.target as HTMLSelectElement).value)}
            >
              ${VIDEO_FORMAT_PRESETS.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
            </select>
          </label>
        </div>

        <div class="control-section">
          <div class="section-head">
            <span>Still Photo</span>
            <button type="button" @click=${() => props.onSnapPhoto(videoRef.value ?? null)}>Snap Photo</button>
          </div>
          <div class="inline-row">
            <label>
              Engine
              <select
                .value=${observe(state$.pipe(map((s) => s.photoEngine)))}
                @change=${(e: Event) => props.onUpdatePhotoConfig({ photoEngine: (e.target as HTMLSelectElement).value as PhotoCaptureEngine })}
              >
                <option value="auto">Auto (ImageCapture → Canvas)</option>
                <option value="takePhoto">takePhoto()</option>
                <option value="grabFrame">grabFrame()</option>
                <option value="canvas">Canvas frame</option>
              </select>
            </label>

            <label>
              Format
              <select
                .value=${observe(state$.pipe(map((s) => s.photoFormat)))}
                @change=${(e: Event) => props.onUpdatePhotoConfig({ photoFormat: (e.target as HTMLSelectElement).value as PhotoFormat })}
              >
                <option value="image/png">PNG</option>
                <option value="image/jpeg">JPEG</option>
                <option value="image/webp">WebP</option>
              </select>
            </label>

            <label>
              <input
                type="checkbox"
                .checked=${observe(state$.pipe(map((s) => s.photoApplyTransform)))}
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

  return withEffect(template, mountEffect$, videoSyncEffect$);
});
