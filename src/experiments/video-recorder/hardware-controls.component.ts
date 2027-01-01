import { html, nothing } from "lit-html";
import { BehaviorSubject, Subject, auditTime, combineLatest, distinctUntilChanged, map, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import {
  formatControlNumericValue,
  parseCameraCapabilities,
  type HardwareControlKey,
  type HardwareControlValue,
  type ParsedControlGroup,
  type ParsedHardwareControl,
} from "./camera-controls";
import type { CameraSession } from "./camera-types";
import "./hardware-controls.component.css";

export interface HardwareControlsProps {
  readonly session: CameraSession;
  readonly onApplyControl: (key: HardwareControlKey, value: HardwareControlValue) => void;
  readonly onResetControls: () => void;
  readonly onRefreshSnapshot: () => void;
  readonly onDismissError: () => void;
}

export const HardwareControls = component((props: HardwareControlsProps) => {
  const rangeInput$ = new Subject<{ readonly key: HardwareControlKey; readonly value: number }>();
  const activeRangeDrafts$ = new BehaviorSubject<Readonly<Partial<Record<HardwareControlKey, number>>>>({});

  const throttledRangeEffect$ = rangeInput$.pipe(
    auditTime(50),
    tap(({ key, value }) => props.onApplyControl(key, value)),
  );

  const hardwareView$ = props.session.state$.pipe(
    map((s) => ({
      capabilities: s.capabilities,
      settings: s.settings,
      trackEnded: s.trackEnded,
    })),
    distinctUntilChanged((a, b) => a.capabilities === b.capabilities && a.settings === b.settings && a.trackEnded === b.trackEnded),
  );

  const groups$ = combineLatest([hardwareView$, activeRangeDrafts$]).pipe(
    map(([{ capabilities, settings, trackEnded }, drafts]) => ({
      groups: parseCameraCapabilities(capabilities, settings),
      drafts,
      trackEnded,
    })),
  );

  const summaryBadge$ = groups$.pipe(
    map(({ groups }) => {
      const supported = groups.reduce((acc, g) => acc + g.supportedCount, 0);
      const total = groups.reduce((acc, g) => acc + g.totalCount, 0);
      return `${supported} / ${total} supported`;
    }),
  );

  const errorBanner$ = props.session.state$.pipe(
    map((s) => s.controlError),
    distinctUntilChanged(),
    map((err) =>
      err
        ? html`
            <div class="control-error" role="alert">
              <span>${err}</span>
              <button type="button" class="dismiss-btn" @click=${props.onDismissError} title="Dismiss error">×</button>
            </div>
          `
        : nothing,
    ),
  );

  const rawJson$ = hardwareView$.pipe(
    map(
      ({ capabilities, settings }) => html`
        <div class="json-grid">
          <div class="json-pane">
            <div class="json-title">track.getCapabilities()</div>
            <pre>${JSON.stringify(capabilities, null, 2)}</pre>
          </div>
          <div class="json-pane">
            <div class="json-title">track.getSettings()</div>
            <pre>${JSON.stringify(settings, null, 2)}</pre>
          </div>
        </div>
      `,
    ),
  );

  const renderControlRow = (control: ParsedHardwareControl, drafts: Readonly<Partial<Record<HardwareControlKey, number>>>, disabled: boolean) => {
    const { definition } = control;

    if (!control.supported) {
      return html`
        <div class="control-row is-unsupported">
          <span class="control-label">
            ${definition.label}
            <code>${definition.key}</code>
          </span>
          <span class="unsupported-pill">Unsupported by hardware/browser</span>
        </div>
      `;
    }

    if (control.kind === "enum") {
      return html`
        <div class="control-row">
          <label class="control-label">
            ${definition.label}
            <code>${definition.key}</code>
          </label>
          <select
            class="control-input"
            ?disabled=${disabled}
            @change=${(e: Event) => props.onApplyControl(definition.key, (e.target as HTMLSelectElement).value)}
          >
            ${control.options.map((opt) => html`<option value=${opt} ?selected=${control.current === opt}>${opt}</option>`)}
          </select>
        </div>
      `;
    }

    if (control.kind === "boolean") {
      return html`
        <div class="control-row">
          <label class="control-label">
            ${definition.label}
            <code>${definition.key}</code>
          </label>
          <label class="bool-toggle">
            <input
              type="checkbox"
              .checked=${control.current}
              ?disabled=${disabled}
              @change=${(e: Event) => props.onApplyControl(definition.key, (e.target as HTMLInputElement).checked)}
            />
            <span>${control.current ? "On" : "Off"}</span>
          </label>
        </div>
      `;
    }

    const draftVal = drafts[definition.key];
    const displayValue = draftVal !== undefined ? draftVal : control.current;
    const numericCurrent = displayValue ?? control.min;
    const autoManualHint = definition.autoManualSwitch ? `Dragging switches ${definition.autoManualSwitch.modeKey} to manual` : "";

    return html`
      <div class="control-row is-range" title=${autoManualHint}>
        <div class="range-header">
          <span class="control-label">
            ${definition.label}
            <code>${definition.key}</code>
          </span>
          <span class="range-value">
            ${formatControlNumericValue(displayValue, control.step, definition.unit)}
            <span class="range-bounds">(${control.min}..${control.max})</span>
          </span>
        </div>
        <input
          type="range"
          min=${String(control.min)}
          max=${String(control.max)}
          step=${String(control.step)}
          .value=${String(numericCurrent)}
          ?disabled=${disabled}
          @input=${(e: Event) => {
            const val = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(val)) {
              activeRangeDrafts$.next({ ...activeRangeDrafts$.value, [definition.key]: val });
              rangeInput$.next({ key: definition.key, value: val });
            }
          }}
          @change=${(e: Event) => {
            const val = Number((e.target as HTMLInputElement).value);
            if (definition.key in activeRangeDrafts$.value) {
              const nextDrafts = { ...activeRangeDrafts$.value };
              delete nextDrafts[definition.key];
              activeRangeDrafts$.next(nextDrafts);
            }
            if (Number.isFinite(val)) {
              props.onApplyControl(definition.key, val);
            }
          }}
        />
      </div>
    `;
  };

  const renderGroup = (group: ParsedControlGroup, drafts: Readonly<Partial<Record<HardwareControlKey, number>>>, disabled: boolean) => html`
    <section class="control-group">
      <header class="group-header">
        <h4>${group.title}</h4>
        <span class="group-count ${group.supportedCount > 0 ? "has-support" : ""}"> ${group.supportedCount}/${group.totalCount} </span>
      </header>
      <div class="group-controls">${group.controls.map((control) => renderControlRow(control, drafts, disabled))}</div>
    </section>
  `;

  const groupsView$ = groups$.pipe(
    map(({ groups, drafts, trackEnded }) => html` <div class="control-groups-grid">${groups.map((group) => renderGroup(group, drafts, trackEnded))}</div> `),
  );

  const template = html`
    <div class="hardware-controls">
      <div class="hw-toolbar">
        <span class="hw-summary">${observe(summaryBadge$)}</span>
        <div class="hw-actions">
          <button type="button" @click=${props.onRefreshSnapshot} title="Re-read track.getCapabilities() and track.getSettings()">Refresh</button>
          <button type="button" @click=${props.onResetControls} title="Reset supported auto modes, zoom, pan, tilt, and toggles">
            Reset Hardware Controls to Auto
          </button>
        </div>
      </div>

      ${observe(errorBanner$)} ${observe(groupsView$)}

      <details class="raw-inspector">
        <summary>Raw Track Inspector (<code>getCapabilities()</code> &amp; <code>getSettings()</code>)</summary>
        ${observe(rawJson$)}
      </details>
    </div>
  `;

  return withEffect(template, throttledRangeEffect$);
});
