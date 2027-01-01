import { html, render } from "lit-html";
import { BehaviorSubject, map } from "rxjs";
import { PreviewTransformBar } from "./features/sources/shared/preview-transform-bar.component";
import { buildCssTransform, IDENTITY_TRANSFORM } from "./features/sources/shared/transform";
import type { VideoTransform } from "./shared/media-types";
import { BrandLogo } from "./shared/ui/brand-logo";
import { FieldRow } from "./shared/ui/field-row.component";
import { FormSection } from "./shared/ui/form-section.component";
import { SourcePanel } from "./shared/ui/source-panel.component";
import { TechnicalDetails } from "./shared/ui/technical-details.component";
import { component, observe } from "./ui-kit";
import "./style.css";
import "./design-system.component.css";

const SWATCHES: readonly (readonly [string, string, string])[] = [
  ["--bg", "#111113", "Canvas"],
  ["--bg-surface", "#1b1b1f", "Control fill"],
  ["--bg-hover", "#25252b", "Hover fill"],
  ["--bg-stage", "#09090b", "Media stage"],
  ["--border", "#2c2c33", "Hairline"],
  ["--border-strong", "#52525e", "Active edge"],
  ["--fg", "#ececef", "Primary ink"],
  ["--fg-muted", "#8e8e98", "Secondary ink"],
  ["--fg-inv", "#09090b", "Inverted ink"],
  ["--accent-rec", "#e5484d", "Record / alert"],
  ["--accent-ok", "#4ade80", "Signal OK"],
  ["--accent-info", "#60a5fa", "Meter / guide"],
];

const DEMO_DIALOG_ID = "ds-sample-dialog";

if (typeof HTMLButtonElement !== "undefined" && !("commandForElement" in HTMLButtonElement.prototype)) {
  void import("invokers-polyfill");
}

const DesignSystemPage = component(() => {
  const showGuides$ = new BehaviorSubject(true);
  const gain$ = new BehaviorSubject(100);
  const focus$ = new BehaviorSubject(0.42);
  const bitrate$ = new BehaviorSubject("8000000");
  const label$ = new BehaviorSubject("Studio Camera A");
  const armed$ = new BehaviorSubject(true);
  const transform$ = new BehaviorSubject<VideoTransform>(IDENTITY_TRANSFORM);

  const sampleTelemetry$ = transform$.pipe(
    map((t) => ({
      app: "Hollywood",
      controlHeight: "26px",
      typeRamp: ["11px", "12px", "13px"],
      transform: t,
      gainPercent: gain$.value,
    })),
  );

  return html`
    <div class="design-system">
      <header class="ds-header">
        <div class="ds-brand">
          ${BrandLogo()}
          <span>Hollywood</span>
          <span class="muted">Design System</span>
        </div>
        <a class="ds-back" href="./">← Back to App</a>
      </header>

      <main class="ds-main">
        <section class="ds-block">
          ${FormSection({
            title: "Color Tokens (12 core tokens)",
            content: html`
              <div class="swatch-grid">
                ${SWATCHES.map(
                  ([token, hex, role]) => html`
                    <div class="swatch">
                      <span class="swatch-chip" style=${`background: var(${token})`}></span>
                      <div class="swatch-meta">
                        <span class="mono">${token}</span>
                        <span class="muted">${role} · ${hex}</span>
                      </div>
                    </div>
                  `,
                )}
              </div>
            `,
          })}
        </section>

        <section class="ds-block">
          ${FormSection({
            title: "Typography (3-Stop Scale + Tabular Numerals)",
            content: html`
              <div class="type-rows">
                <div class="type-row">
                  <span class="mono muted">--text-xs · 11px</span>
                  <span class="sample-xs">Section header · Metadata badge · Uppercase tracking</span>
                </div>
                <div class="type-row">
                  <span class="mono muted">--text-sm · 12px</span>
                  <span class="sample-sm">Default UI body, button labels, form controls, and device names.</span>
                </div>
                <div class="type-row">
                  <span class="mono muted">--text-md · 13px</span>
                  <span class="sample-md">Hollywood — Brand wordmark &amp; primary dialog titles</span>
                </div>
                <div class="type-row">
                  <span class="mono muted">.mono · tabular</span>
                  <span class="mono">00:00:00 · 18:49:59 · 1920×1080 @ 60 fps · 48.0 kHz · 24.8 MB</span>
                </div>
              </div>
            `,
          })}
        </section>

        <section class="ds-block">
          ${FormSection({
            title: "Buttons & Cross-Platform Alignment (26px Rhythm)",
            action: html`
              <label class="check-label">
                <input type="checkbox" .checked=${observe(showGuides$)} @change=${(e: Event) => showGuides$.next((e.target as HTMLInputElement).checked)} />
                Alignment guides
              </label>
            `,
            content: html`
              <div class=${observe(showGuides$.pipe(map((on) => (on ? "inline-bar show-guides" : "inline-bar"))))}>
                <button type="button">+ Camera</button>
                <button type="button" class="btn-accent">Update</button>
                <button type="button" class="btn-danger">Stop</button>
                <button type="button" disabled>Disabled</button>
                <button type="button" class="btn-icon" aria-label="Move up">↑</button>
                <button type="button" class="btn-icon" aria-label="Move down">↓</button>
                <button type="button" class="btn-icon" aria-label="Remove">×</button>
                <input
                  type="text"
                  class="input-sm"
                  aria-label="Source label"
                  .value=${observe(label$)}
                  @input=${(e: Event) => label$.next((e.target as HTMLInputElement).value)}
                />
                <input type="number" class="input-num" aria-label="Frame rate" value="60" min="1" max="240" />
                <select aria-label="Video bitrate" .value=${observe(bitrate$)} @change=${(e: Event) => bitrate$.next((e.target as HTMLSelectElement).value)}>
                  <option value="5000000">5 Mbps</option>
                  <option value="8000000">8 Mbps</option>
                  <option value="16000000">16 Mbps</option>
                </select>
                <label class="check-label">
                  <input type="checkbox" .checked=${observe(armed$)} @change=${(e: Event) => armed$.next((e.target as HTMLInputElement).checked)} />
                  Armed
                </label>
              </div>
            `,
          })}
        </section>

        <section class="ds-block">
          ${FormSection({
            title: "Composed Source Panel (SourcePanel + FormSection + FieldRow + TransformBar)",
            content: SourcePanel({
              preview: html`
                <div class="stage-card">
                  <div class="stage-frame mono" style=${observe(transform$.pipe(map((t) => `transform: ${buildCssTransform(t)}`)))}>
                    <strong>16:9 STAGE</strong>
                    <span class="muted"
                      >${observe(transform$.pipe(map((t) => `rot ${t.rotation}° · H:${t.flipH ? "on" : "off"} · V:${t.flipV ? "on" : "off"}`)))}</span
                    >
                  </div>
                  ${PreviewTransformBar({ transform$, onChange: (next) => transform$.next(next) })}
                </div>
              `,
              controls: html`
                ${FormSection({
                  title: "Capture",
                  action: html`<button type="button" @click=${() => transform$.next(IDENTITY_TRANSFORM)}>Reset</button>`,
                  content: html`
                    ${FieldRow({
                      label: "Name",
                      asLabel: true,
                      control: html`<input type="text" .value=${observe(label$)} @input=${(e: Event) => label$.next((e.target as HTMLInputElement).value)} />`,
                    })}
                    ${FieldRow({
                      label: "Bitrate",
                      asLabel: true,
                      control: html`
                        <select .value=${observe(bitrate$)} @change=${(e: Event) => bitrate$.next((e.target as HTMLSelectElement).value)}>
                          <option value="5000000">5 Mbps</option>
                          <option value="8000000">8 Mbps</option>
                          <option value="16000000">16 Mbps</option>
                        </select>
                        <button type="button">Snap</button>
                      `,
                    })}
                    ${FieldRow({
                      label: "Gain",
                      slider: true,
                      asLabel: true,
                      control: html`
                        <input
                          type="range"
                          min="0"
                          max="200"
                          step="1"
                          .value=${observe(gain$.pipe(map(String)))}
                          @input=${(e: Event) => gain$.next(Number((e.target as HTMLInputElement).value))}
                        />
                        <span class="mono slider-val">${observe(gain$.pipe(map((v) => `${v}%`)))}</span>
                      `,
                    })}
                    ${FieldRow({
                      label: "Focus",
                      slider: true,
                      asLabel: true,
                      control: html`
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.01"
                          .value=${observe(focus$.pipe(map(String)))}
                          @input=${(e: Event) => focus$.next(Number((e.target as HTMLInputElement).value))}
                        />
                        <span class="mono slider-val">${observe(focus$.pipe(map((v) => v.toFixed(2))))}</span>
                      `,
                    })}
                  `,
                })}
                ${TechnicalDetails({ data$: sampleTelemetry$ })}
              `,
            }),
          })}
        </section>

        <section class="ds-block">
          ${FormSection({
            title: "Keyboard Hints & Dialog Surface",
            action: html`<button type="button" commandfor=${DEMO_DIALOG_ID} command="show-modal">Open Sample Dialog</button>`,
            content: html`
              <div class="kbd-row">
                <span class="kbd-item"><kbd>Space</kbd><span class="muted">Record / Stop</span></span>
                <span class="kbd-item"><kbd>P</kbd><span class="muted">Snap All</span></span>
                <span class="kbd-item"><kbd>Shift</kbd>+<kbd>Click</kbd><span class="muted">Multi-expand</span></span>
                <span class="kbd-item"><kbd>Esc</kbd><span class="muted">Close panel</span></span>
              </div>
            `,
          })}
        </section>
      </main>

      <dialog id=${DEMO_DIALOG_ID} class="ds-dialog" closedby="any" aria-labelledby="ds-dialog-title">
        <div class="dialog-head">
          <strong id="ds-dialog-title">Sample Dialog</strong>
          <button type="button" class="btn-icon" commandfor=${DEMO_DIALOG_ID} command="close" aria-label="Close">×</button>
        </div>
        <div class="dialog-body">
          <p class="muted">Normalized native &lt;dialog&gt; surface with consistent 1px hairline borders, dark backdrop, and aligned action controls.</p>
          ${FieldRow({
            label: "Preset",
            asLabel: true,
            control: html`<select>
              <option>Studio Default (1080p · 8 Mbps)</option>
              <option>High Motion (1080p60 · 16 Mbps)</option>
            </select>`,
          })}
        </div>
        <div class="dialog-foot">
          <button type="button" commandfor=${DEMO_DIALOG_ID} command="close">Cancel</button>
          <button type="button" class="btn-accent" commandfor=${DEMO_DIALOG_ID} command="close">Apply</button>
        </div>
      </dialog>
    </div>
  `;
});

render(DesignSystemPage(), document.querySelector<HTMLDivElement>("#app")!);
