import { html, nothing } from "lit-html";
import { concatMap, distinctUntilChanged, groupBy, map, mergeMap, Subject, throttleTime } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { CONTROL_GROUPS, getRangeStep, parsePhotoControls, parseTrackControls, type ParsedTrackControl } from "./camera-capabilities";
import { applyTrackControlChange, updateDesiredPhotoSetting } from "./camera-manager";
import type { CameraSession, FillLightMode, RangeCapability, TrackControlKey } from "./types";
import "./camera-controls.component.css";

export interface CameraControlsProps {
  readonly session: CameraSession;
  readonly onResetAuto: () => void;
  readonly onRefreshHardware: () => void;
}

interface ControlChangeEvent {
  readonly key: TrackControlKey;
  readonly value: string | number | boolean;
}

export const CameraControlsComponent = component((props: CameraControlsProps) => {
  const controlChange$ = new Subject<ControlChangeEvent>();

  const applyControlEffect$ = controlChange$.pipe(
    groupBy((ev) => ev.key),
    mergeMap((group$) =>
      group$.pipe(
        throttleTime(60, undefined, { leading: true, trailing: true }),
        concatMap((ev) => applyTrackControlChange(props.session, ev.key, ev.value)),
      ),
    ),
  );

  const errorBanner$ = props.session.state$.pipe(map((s) => (s.lastError ? html`<div class="control-error" role="alert">${s.lastError}</div>` : nothing)));

  const isBusy$ = props.session.state$.pipe(map((s) => s.isEnded));

  const trackGroups$ = props.session.state$.pipe(
    distinctUntilChanged((a, b) => a.trackCapabilities === b.trackCapabilities && a.trackSettings === b.trackSettings && a.isEnded === b.isEnded),
    map((state) => {
      const parsed = parseTrackControls(state.trackCapabilities, state.trackSettings);
      return CONTROL_GROUPS.map((group) => {
        const items = parsed.filter((item) => item.descriptor.group === group.id);
        return html`
          <fieldset class="control-group">
            <legend>${group.title}</legend>
            <div class="control-list">
              ${items.map((item) => renderTrackControlRow(item, state.isEnded, (key, value) => controlChange$.next({ key, value })))}
            </div>
          </fieldset>
        `;
      });
    }),
  );

  const photoControls$ = props.session.state$.pipe(
    distinctUntilChanged(
      (a, b) =>
        a.photoCapabilities === b.photoCapabilities &&
        a.desiredPhotoSettings === b.desiredPhotoSettings &&
        a.photoSettings === b.photoSettings &&
        a.isEnded === b.isEnded,
    ),
    map((state) => {
      const parsed = parsePhotoControls(state.photoCapabilities, state.desiredPhotoSettings, state.photoSettings);
      return html`
        <fieldset class="control-group is-photo-group">
          <legend>ImageCapture Still-Photo Controls (<code>PhotoCapabilities</code>)</legend>
          <div class="control-list">
            ${renderPhotoDimensionRow(
              "Image Width",
              "px",
              parsed.imageWidth.supported,
              parsed.imageWidth.range,
              parsed.imageWidth.currentValue,
              state.isEnded,
              (val) => updateDesiredPhotoSetting(props.session, "imageWidth", val),
            )}
            ${renderPhotoDimensionRow(
              "Image Height",
              "px",
              parsed.imageHeight.supported,
              parsed.imageHeight.range,
              parsed.imageHeight.currentValue,
              state.isEnded,
              (val) => updateDesiredPhotoSetting(props.session, "imageHeight", val),
            )}
            ${renderFillLightRow(parsed.fillLightMode.supported, parsed.fillLightMode.options, parsed.fillLightMode.currentValue, state.isEnded, (val) =>
              updateDesiredPhotoSetting(props.session, "fillLightMode", val),
            )}
            ${renderRedEyeRow(parsed.redEyeReduction.supported, parsed.redEyeReduction.mode, parsed.redEyeReduction.currentValue, state.isEnded, (val) =>
              updateDesiredPhotoSetting(props.session, "redEyeReduction", val),
            )}
          </div>
        </fieldset>
      `;
    }),
  );

  const inspectorJson$ = props.session.state$.pipe(
    map((state) =>
      JSON.stringify(
        {
          trackCapabilities: state.trackCapabilities,
          trackSettings: state.trackSettings,
          photoCapabilities: state.photoCapabilities,
          photoSettings: state.photoSettings,
          desiredPhotoSettings: state.desiredPhotoSettings,
        },
        null,
        2,
      ),
    ),
  );

  const template = html`
    <section class="camera-controls-component">
      <div class="controls-header">
        <h3>Hardware &amp; Photo Controls</h3>
        <div class="controls-actions">
          <button type="button" ?disabled=${observe(isBusy$)} @click=${props.onRefreshHardware}>Refresh</button>
          <button type="button" ?disabled=${observe(isBusy$)} @click=${props.onResetAuto}>Reset Camera Controls to Auto</button>
        </div>
      </div>

      ${observe(errorBanner$)}

      <div class="controls-grid">${observe(trackGroups$)} ${observe(photoControls$)}</div>

      <details class="json-inspector">
        <summary>Inspect Capabilities &amp; Settings JSON (<code>track</code> + <code>photo</code>)</summary>
        <pre>${observe(inspectorJson$)}</pre>
      </details>
    </section>
  `;

  return withEffect(template, applyControlEffect$);
});

function renderTrackControlRow(item: ParsedTrackControl, disabled: boolean, onChange: (key: TrackControlKey, value: string | number | boolean) => void) {
  const { descriptor, supported, range, options, currentValue } = item;

  if (!supported) {
    return html`
      <div class="control-row is-unsupported">
        <span class="control-label">
          ${descriptor.label}
          <code class="control-key">${descriptor.key}</code>
        </span>
        <span class="unsupported-badge">Unsupported by hardware/browser</span>
      </div>
    `;
  }

  if (descriptor.kind === "select") {
    const selected = typeof currentValue === "string" ? currentValue : (options[0] ?? "");
    return html`
      <label class="control-row">
        <span class="control-label">
          ${descriptor.label}
          <code class="control-key">${descriptor.key}</code>
        </span>
        <select ?disabled=${disabled} .value=${selected} @change=${(e: Event) => onChange(descriptor.key, (e.target as HTMLSelectElement).value)}>
          ${options.map((opt) => html`<option value=${opt} ?selected=${opt === selected}>${opt}</option>`)}
        </select>
      </label>
    `;
  }

  if (descriptor.kind === "range" && range) {
    const step = getRangeStep(range);
    const numericVal = typeof currentValue === "number" ? currentValue : range.min;
    const autoHint = descriptor.autoManualModeKey ? `auto→manual` : "";
    return html`
      <label class="control-row is-range">
        <span class="control-label">
          ${descriptor.label}
          <code class="control-key">${descriptor.key}</code>
          ${autoHint ? html`<span class="control-hint" title="Adjusting switches mode to manual if supported">${autoHint}</span>` : nothing}
        </span>
        <div class="range-input-wrap">
          <input
            type="range"
            ?disabled=${disabled}
            min=${String(range.min)}
            max=${String(range.max)}
            step=${String(step)}
            .value=${String(numericVal)}
            @input=${(e: Event) => onChange(descriptor.key, Number((e.target as HTMLInputElement).value))}
          />
          <span class="range-value"> ${formatNumber(numericVal)}${descriptor.unit ? ` ${descriptor.unit}` : ""} </span>
        </div>
      </label>
    `;
  }

  const boolVal = Boolean(currentValue);
  return html`
    <label class="control-row is-boolean">
      <span class="control-label">
        ${descriptor.label}
        <code class="control-key">${descriptor.key}</code>
      </span>
      <span class="bool-toggle">
        <input
          type="checkbox"
          ?disabled=${disabled}
          .checked=${boolVal}
          @change=${(e: Event) => onChange(descriptor.key, (e.target as HTMLInputElement).checked)}
        />
        <span>${boolVal ? "On" : "Off"}</span>
      </span>
    </label>
  `;
}

function renderPhotoDimensionRow(
  label: string,
  unit: string,
  supported: boolean,
  range: RangeCapability | null,
  currentValue: number | undefined,
  disabled: boolean,
  onChange: (value: number) => void,
) {
  const keyName = label === "Image Width" ? "imageWidth" : "imageHeight";
  if (!supported || !range) {
    return html`
      <div class="control-row is-unsupported">
        <span class="control-label">
          ${label}
          <code class="control-key">${keyName}</code>
        </span>
        <span class="unsupported-badge">Unsupported by hardware/browser</span>
      </div>
    `;
  }

  const step = getRangeStep(range);
  const val = typeof currentValue === "number" ? currentValue : range.max;
  return html`
    <label class="control-row is-range">
      <span class="control-label">
        ${label}
        <code class="control-key">${keyName}</code>
        <span class="control-hint">${Math.round(range.min)}–${Math.round(range.max)}</span>
      </span>
      <div class="range-input-wrap">
        <input
          type="range"
          ?disabled=${disabled}
          min=${String(range.min)}
          max=${String(range.max)}
          step=${String(step)}
          .value=${String(val)}
          @input=${(e: Event) => onChange(Number((e.target as HTMLInputElement).value))}
        />
        <input
          type="number"
          class="photo-num-input"
          ?disabled=${disabled}
          min=${String(range.min)}
          max=${String(range.max)}
          step=${String(step)}
          .value=${String(Math.round(val))}
          @change=${(e: Event) => onChange(Number((e.target as HTMLInputElement).value))}
        />
        <span class="range-unit">${unit}</span>
      </div>
    </label>
  `;
}

function renderFillLightRow(
  supported: boolean,
  options: readonly FillLightMode[],
  currentValue: FillLightMode | undefined,
  disabled: boolean,
  onChange: (value: FillLightMode) => void,
) {
  if (!supported) {
    return html`
      <div class="control-row is-unsupported">
        <span class="control-label">
          Fill Light Mode
          <code class="control-key">fillLightMode</code>
        </span>
        <span class="unsupported-badge">Unsupported by hardware/browser</span>
      </div>
    `;
  }

  const selected = currentValue ?? options[0] ?? "auto";
  return html`
    <label class="control-row">
      <span class="control-label">
        Fill Light Mode
        <code class="control-key">fillLightMode</code>
      </span>
      <select ?disabled=${disabled} .value=${selected} @change=${(e: Event) => onChange((e.target as HTMLSelectElement).value as FillLightMode)}>
        ${options.map((opt) => html`<option value=${opt} ?selected=${opt === selected}>${opt}</option>`)}
      </select>
    </label>
  `;
}

function renderRedEyeRow(supported: boolean, mode: string | null, currentValue: boolean | undefined, disabled: boolean, onChange: (value: boolean) => void) {
  if (!supported) {
    const label = mode === "always" || mode === "never" ? `Fixed: ${mode} (not controllable)` : "Unsupported by hardware/browser";
    return html`
      <div class="control-row is-unsupported">
        <span class="control-label">
          Red-Eye Reduction
          <code class="control-key">redEyeReduction</code>
        </span>
        <span class="unsupported-badge">${label}</span>
      </div>
    `;
  }

  const checked = Boolean(currentValue);
  return html`
    <label class="control-row is-boolean">
      <span class="control-label">
        Red-Eye Reduction
        <code class="control-key">redEyeReduction</code>
      </span>
      <span class="bool-toggle">
        <input type="checkbox" ?disabled=${disabled} .checked=${checked} @change=${(e: Event) => onChange((e.target as HTMLInputElement).checked)} />
        <span>${checked ? "On" : "Off"}</span>
      </span>
    </label>
  `;
}

function formatNumber(val: number): string {
  if (Number.isInteger(val)) return String(val);
  return Number(val.toFixed(2)).toString();
}
