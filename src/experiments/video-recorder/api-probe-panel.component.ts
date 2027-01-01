import { html } from "lit-html";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import type { EnvironmentProbeResult } from "./api-probe";
import "./api-probe-panel.component.css";

export interface ApiProbePanelProps {
  readonly probe$: Observable<EnvironmentProbeResult | null>;
  readonly onReprobe: () => void;
}

export const ApiProbePanel = component((props: ApiProbePanelProps) => {
  const body$ = props.probe$.pipe(
    map((probe) => {
      if (!probe) {
        return html`<p class="probe-loading">Probing browser media &amp; recording APIs…</p>`;
      }

      return html`
        <div class="probe-sections">
          <section class="probe-section">
            <header class="section-head">
              <h3>Browser APIs &amp; Permissions</h3>
              <button type="button" @click=${props.onReprobe}>Re-probe</button>
            </header>
            <ul class="feature-list">
              ${probe.features.map(
                (item) => html`
                  <li class="feature-row">
                    <div class="feature-main">
                      <span class="dot ${item.supported ? "is-yes" : "is-no"}"></span>
                      <span class="feature-label">${item.label}</span>
                    </div>
                    <span class="feature-detail">${item.detail}</span>
                  </li>
                `,
              )}
            </ul>
          </section>

          <section class="probe-section">
            <header class="section-head">
              <h3>MediaRecorder Codecs</h3>
              <span class="count-pill">${probe.supportedCodecs.length}/${probe.codecs.length}</span>
            </header>
            <ul class="codec-list">
              ${probe.codecs.map(
                (codec) => html`
                  <li class="codec-row ${codec.supported ? "is-supported" : "is-unsupported"}">
                    <div class="codec-info">
                      <span class="codec-name">${codec.label}</span>
                      <code>${codec.mimeType}</code>
                    </div>
                    <span class="status-tag ${codec.supported ? "is-yes" : "is-no"}"> ${codec.supported ? "Supported" : "No"} </span>
                  </li>
                `,
              )}
            </ul>
          </section>

          <section class="probe-section">
            <header class="section-head">
              <h3>getSupportedConstraints()</h3>
              <span class="count-pill">${probe.supportedConstraintCount}/${probe.constraints.length}</span>
            </header>
            <div class="constraints-grid">
              ${probe.constraints.map(
                (entry) => html`
                  <span
                    class="constraint-chip ${entry.supported ? "is-yes" : "is-no"}"
                    title=${entry.supported ? "Supported by browser" : "Not reported by getSupportedConstraints()"}
                  >
                    <span class="dot ${entry.supported ? "is-yes" : "is-no"}"></span>
                    <code>${entry.key}</code>
                  </span>
                `,
              )}
            </div>
          </section>
        </div>
      `;
    }),
  );

  return html`<div class="api-probe-panel">${observe(body$)}</div>`;
});
