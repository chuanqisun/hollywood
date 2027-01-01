import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, map, type Observable } from "rxjs";
import type { DeviceOption, PhotoCaptureEngine, PhotoFormat } from "../../../shared/media-types";
import { select } from "../../../shared/rx";
import { FieldRow } from "../../../shared/ui/field-row.component";
import { FormSection } from "../../../shared/ui/form-section.component";
import { SourcePanel } from "../../../shared/ui/source-panel.component";
import { TechnicalDetails } from "../../../shared/ui/technical-details.component";
import { component, observe } from "../../../ui-kit";
import { VideoPreview } from "../shared/video-preview.component";
import { VideoRecordingFields } from "../shared/video-recording-fields.component";
import type { CameraSourceHandle } from "../types";
import { CameraAssistOverlay } from "./camera-assist-overlay.component";
import {
  formatCameraModeLabel,
  getSupportedCameraDimensions,
  getSupportedCameraFps,
  parseCameraCapabilities,
  parseCameraDimensionRanges,
} from "./camera-constraints";
import "./camera-panel.component.css";

export interface CameraPanelProps {
  readonly source: CameraSourceHandle;
  readonly cameras$: Observable<readonly DeviceOption[]>;
  readonly videoMimeTypes: readonly string[];
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onSnapPhoto: (videoEl: HTMLVideoElement | null) => void;
}

export const CameraPanel = component((props: CameraPanelProps) => {
  const { source } = props;
  const customWidthRef = createRef<HTMLInputElement>();
  const customHeightRef = createRef<HTMLInputElement>();
  const customFpsRef = createRef<HTMLSelectElement>();
  let liveVideoEl: HTMLVideoElement | null = null;

  const previewPaused$ = select(
    combineLatest([props.isRecordingOrPaused$, select(source.state$, (s) => s.pausePreviewOnRec)]),
    ([rec, pauseOnRec]) => rec && pauseOnRec,
  );
  const transform$ = select(source.state$, (s) => s.transform);
  const dimensions$ = select(
    source.state$,
    (s) => ({ width: s.width, height: s.height }),
    (a, b) => a.width === b.width && a.height === b.height,
  );

  const deviceOptions$ = combineLatest([props.cameras$, select(source.state$, (s) => s.deviceId)]).pipe(
    map(
      ([cameras, currentId]) => html`
        ${cameras.length === 0 ? html`<option value=${currentId}>Current camera</option>` : nothing}
        ${cameras.map((cam) => html`<option value=${cam.deviceId} ?selected=${cam.deviceId === currentId}>${cam.label}</option>`)}
      `,
    ),
  );

  const prefsBar$ = select(source.state$, (s) => s.hasCustomPrefs).pipe(
    map((hasCustom) =>
      hasCustom
        ? html`
            <div class="section-actions">
              <button
                type="button"
                title="Promote this camera's resolution, codec, bitrate, transform, and photo format to default for all cameras"
                @click=${() => source.saveAsTypeDefault()}
              >
                Save as default
              </button>
              <button
                type="button"
                title="Clear saved per-device overrides and reset this camera back to Camera defaults"
                @click=${() => void source.resetToDefaults()}
              >
                Reset
              </button>
            </div>
          `
        : nothing,
    ),
  );

  const dimensionControls$ = select(
    source.state$,
    (s) => ({ rawCaps: s.rawCapabilities, width: s.width, height: s.height, frameRate: s.frameRate }),
    (a, b) => a.rawCaps === b.rawCaps && a.width === b.width && a.height === b.height && a.frameRate === b.frameRate,
  ).pipe(
    map(({ rawCaps, width, height, frameRate }) => {
      const presets = getSupportedCameraDimensions(rawCaps);
      const fpsOptions = getSupportedCameraFps(rawCaps);
      const ranges = parseCameraDimensionRanges(rawCaps);
      const currentKey = width && height ? `${width}x${height}` : "";
      const hasCurrentPreset = presets.some((p) => p.id === currentKey);

      const applyPreset = (id: string) => {
        const preset = presets.find((p) => p.id === id);
        if (preset) void source.applyDimensions(preset.width, preset.height, Number(customFpsRef.value?.value || 0) || frameRate || undefined);
      };

      const applyCustom = () => {
        const w = Number(customWidthRef.value?.value || width);
        const h = Number(customHeightRef.value?.value || height);
        if (w > 0 && h > 0) void source.applyDimensions(w, h, Number(customFpsRef.value?.value || 0) || undefined);
      };

      return FormSection({
        title: "Resolution",
        action: ranges.width && ranges.height ? html`<span class="mono">Max ${Math.round(ranges.width.max)}×${Math.round(ranges.height.max)}</span>` : nothing,
        content: html`
          ${FieldRow({
            label: "Size & Rate",
            control: html`
              <select aria-label="Resolution preset" @change=${(e: Event) => applyPreset((e.target as HTMLSelectElement).value)}>
                ${!hasCurrentPreset && currentKey ? html`<option value=${currentKey} selected>${width}×${height}</option>` : nothing}
                ${presets.map((p) => html`<option value=${p.id} ?selected=${p.id === currentKey}>${p.label}</option>`)}
              </select>
              <select
                ${ref(customFpsRef)}
                aria-label="Frame rate"
                @change=${(e: Event) => {
                  const fps = Number((e.target as HTMLSelectElement).value) || undefined;
                  if (width && height) void source.applyDimensions(width, height, fps);
                }}
              >
                <option value="0" ?selected=${!frameRate}>Auto rate</option>
                ${fpsOptions.map((fps) => html`<option value=${String(fps)} ?selected=${frameRate === fps}>${fps} fps</option>`)}
              </select>
            `,
          })}
          ${FieldRow({
            label: "Custom",
            control: html`
              <input
                ${ref(customWidthRef)}
                class="dim-input mono"
                type="number"
                aria-label="Custom width"
                min=${String(ranges.width?.min ?? 160)}
                max=${String(ranges.width?.max ?? 7680)}
                .value=${String(width || 1920)}
              />
              <span class="muted">×</span>
              <input
                ${ref(customHeightRef)}
                class="dim-input mono"
                type="number"
                aria-label="Custom height"
                min=${String(ranges.height?.min ?? 120)}
                max=${String(ranges.height?.max ?? 4320)}
                .value=${String(height || 1080)}
              />
              <button type="button" @click=${applyCustom}>Apply</button>
            `,
          })}
        `,
      });
    }),
  );

  const capabilitiesView$ = select(
    source.state$,
    (s) => ({ rawCaps: s.rawCapabilities, controls: s.controls }),
    (a, b) => a.rawCaps === b.rawCaps && a.controls === b.controls,
  ).pipe(
    map(({ rawCaps, controls }) => {
      const parsed = parseCameraCapabilities(rawCaps);
      const supported = parsed.filter((p) => p.supported);
      const unsupported = parsed.filter((p) => !p.supported);

      return FormSection({
        title: "Controls",
        action: supported.length > 0 ? html`<button type="button" @click=${() => void source.resetControls()}>Reset Auto</button>` : nothing,
        content: html`
          ${
            supported.length === 0
              ? html`<span class="muted sub-meta">No hardware controls exposed by this camera.</span>`
              : html`
                  <div class="controls-list">
                    ${supported.map((item) => {
                      const key = item.descriptor.key;
                      const cur = controls[key];
                      if (item.descriptor.kind === "enum" && item.options) {
                        return FieldRow({
                          asLabel: true,
                          label: item.descriptor.label,
                          labelTitle: item.descriptor.tooltip,
                          control: html`
                            <select @change=${(e: Event) => void source.applyControl(key, (e.target as HTMLSelectElement).value)}>
                              ${item.options.map((opt) => html`<option value=${opt} ?selected=${cur === opt}>${formatCameraModeLabel(opt, item.options)}</option>`)}
                            </select>
                          `,
                        });
                      }
                      if (item.descriptor.kind === "range" && item.range) {
                        const numVal = typeof cur === "number" ? cur : item.range.min;
                        return FieldRow({
                          asLabel: true,
                          slider: true,
                          label: item.descriptor.label,
                          labelTitle: item.descriptor.tooltip,
                          control: html`
                            <input
                              type="range"
                              min=${String(item.range.min)}
                              max=${String(item.range.max)}
                              step=${String(item.range.step)}
                              .value=${String(numVal)}
                              @input=${(e: Event) => void source.applyControl(key, Number((e.target as HTMLInputElement).value))}
                            />
                            <span class="mono slider-val" title=${item.descriptor.unitTooltip ?? ""}
                              >${numVal}${item.descriptor.unit ? ` ${item.descriptor.unit}` : ""}</span
                            >
                          `,
                        });
                      }
                      return FieldRow({
                        asLabel: true,
                        label: item.descriptor.label,
                        labelTitle: item.descriptor.tooltip,
                        control: html`<input
                          type="checkbox"
                          .checked=${Boolean(cur)}
                          @change=${(e: Event) => void source.applyControl(key, (e.target as HTMLInputElement).checked)}
                        />`,
                      });
                    })}
                  </div>
                `
          }
          ${
            unsupported.length > 0
              ? html`
                  <details class="sub-meta muted">
                    <summary>Unsupported (${unsupported.length})</summary>
                    <p class="mono">${unsupported.map((u) => u.descriptor.label).join(", ")}</p>
                  </details>
                `
              : nothing
          }
        `,
      });
    }),
  );

  const photoCapsView$ = select(
    source.state$,
    (s) => ({ caps: s.photoCapabilities, photoSettings: s.photoSettings }),
    (a, b) => a.caps === b.caps && a.photoSettings === b.photoSettings,
  ).pipe(
    map(({ caps, photoSettings }) => {
      if (!caps || (!caps.fillLightMode?.length && caps.redEyeReduction !== "controllable")) return nothing;
      return FieldRow({
        label: "Flash",
        control: html`
          ${
            caps.fillLightMode?.length
              ? html`
                  <select @change=${(e: Event) => source.updatePhotoSettings({ fillLightMode: (e.target as HTMLSelectElement).value })}>
                    <option value="">Default</option>
                    ${caps.fillLightMode.map((m) => html`<option value=${m} ?selected=${photoSettings.fillLightMode === m}>${m}</option>`)}
                  </select>
                `
              : nothing
          }
          ${
            caps.redEyeReduction === "controllable"
              ? html`
                  <label class="check-label">
                    <input
                      type="checkbox"
                      .checked=${Boolean(photoSettings.redEyeReduction)}
                      @change=${(e: Event) => source.updatePhotoSettings({ redEyeReduction: (e.target as HTMLInputElement).checked })}
                    />
                    Red-eye reduction
                  </label>
                `
              : nothing
          }
        `,
      });
    }),
  );

  const technicalData$ = select(
    source.state$,
    (s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities }),
    (a, b) => a.settings === b.settings && a.capabilities === b.capabilities,
  );

  return SourcePanel({
    className: "camera-panel",
    preview: VideoPreview({
      stream$: source.stream$,
      transform$,
      dimensions$,
      paused$: previewPaused$,
      onSetTransform: (next) => source.setTransform(next),
      onVideoElement: (el) => {
        liveVideoEl = el;
      },
      renderOverlay: (ctx) =>
        CameraAssistOverlay({
          source,
          getVideoElement: ctx.getVideoElement,
          getStageElement: ctx.getStageElement,
          isHovered$: ctx.isHovered$,
          previewPaused$: ctx.previewPaused$,
        }),
    }),
    controls: html`
      ${FormSection({
        title: "Camera",
        action: html`${observe(prefsBar$)}`,
        content: html`
          ${FieldRow({
            label: "Name",
            control: html`<input
              type="text"
              .value=${observe(select(source.state$, (s) => s.label))}
              @input=${(e: Event) => source.rename((e.target as HTMLInputElement).value)}
            />`,
          })}
          ${FieldRow({
            label: "Device",
            control: html`
              <select @change=${(e: Event) => void source.switchDeviceOrPtz((e.target as HTMLSelectElement).value, source.state$.value.requestPtz)}>
                ${observe(deviceOptions$)}
              </select>
              <label class="check-label" title="Request camera permission to control optical or digital pan, tilt, and zoom">
                <input
                  type="checkbox"
                  .checked=${observe(select(source.state$, (s) => s.requestPtz))}
                  @change=${(e: Event) => void source.switchDeviceOrPtz(source.state$.value.deviceId, (e.target as HTMLInputElement).checked)}
                />
                Pan / Tilt / Zoom
              </label>
            `,
          })}
        `,
      })}
      ${observe(dimensionControls$)}
      ${VideoRecordingFields({ state$: source.state$, videoMimeTypes: props.videoMimeTypes, onUpdate: (patch) => source.updateRecording(patch) })}
      ${FormSection({
        title: "Photo",
        action: html`<button type="button" @click=${() => props.onSnapPhoto(liveVideoEl)}>Snap Photo</button>`,
        content: html`
          ${FieldRow({
            label: "Format",
            control: html`
              <select
                .value=${observe(select(source.state$, (s) => s.photoFormat))}
                @change=${(e: Event) => source.updatePhotoConfig({ photoFormat: (e.target as HTMLSelectElement).value as PhotoFormat })}
              >
                <option value="image/jpeg">JPEG</option>
                <option value="image/png">PNG</option>
                <option value="image/webp">WebP</option>
              </select>
              <select
                aria-label="Capture method"
                .value=${observe(select(source.state$, (s) => s.photoEngine))}
                @change=${(e: Event) => source.updatePhotoConfig({ photoEngine: (e.target as HTMLSelectElement).value as PhotoCaptureEngine })}
              >
                <option value="auto">Auto (Instant)</option>
                <option value="takePhoto">Hardware still</option>
                <option value="grabFrame">Video frame</option>
                <option value="canvas">Canvas frame</option>
              </select>
              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${observe(select(source.state$, (s) => s.photoApplyTransform))}
                  @change=${(e: Event) => source.updatePhotoConfig({ photoApplyTransform: (e.target as HTMLInputElement).checked })}
                />
                Apply flip/rotate
              </label>
            `,
          })}
          ${observe(photoCapsView$)}
        `,
      })}
      ${observe(capabilitiesView$)} ${TechnicalDetails({ data$: technicalData$ })}
    `,
  });
});
