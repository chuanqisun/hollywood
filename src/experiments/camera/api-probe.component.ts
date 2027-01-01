import { html } from "lit-html";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import type { CapabilityProbeReport, ProbeItem } from "./types";
import "./api-probe.component.css";

export interface ApiProbeProps {
  readonly report$: Observable<CapabilityProbeReport>;
  readonly onRefresh: () => void;
}

export const ApiProbeComponent = component((props: ApiProbeProps) => {
  const summary$ = props.report$.pipe(map((r) => `${r.supportedCount} / ${r.totalCount} supported`));
  const probedAt$ = props.report$.pipe(map((r) => new Date(r.probedAtIso).toLocaleTimeString()));
  const apiRows$ = props.report$.pipe(map((r) => r.apiItems.map((item) => renderProbeItem(item))));
  const constraintRows$ = props.report$.pipe(map((r) => r.constraintItems.map((item) => renderProbeItem(item))));
  const rawJson$ = props.report$.pipe(map((r) => JSON.stringify(r.rawSupportedConstraints, null, 2)));

  const handleRefresh = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    props.onRefresh();
  };

  return html`
    <details class="api-probe-component">
      <summary class="probe-summary">
        <span class="probe-title">API Capability &amp; Environment Probe</span>
        <span class="probe-badge">${observe(summary$)}</span>
        <span class="probe-time">Probed ${observe(probedAt$)}</span>
        <button type="button" class="probe-refresh" @click=${handleRefresh}>Re-probe</button>
      </summary>

      <div class="probe-body">
        <section class="probe-section">
          <h3>Browser &amp; ImageCapture APIs</h3>
          <ul class="probe-grid">
            ${observe(apiRows$)}
          </ul>
        </section>

        <section class="probe-section">
          <h3><code>navigator.mediaDevices.getSupportedConstraints()</code> (Camera Properties)</h3>
          <ul class="probe-grid is-compact">
            ${observe(constraintRows$)}
          </ul>
        </section>

        <details class="probe-raw">
          <summary>Raw <code>getSupportedConstraints()</code> JSON</summary>
          <pre>${observe(rawJson$)}</pre>
        </details>
      </div>
    </details>
  `;
});

function renderProbeItem(item: ProbeItem) {
  return html`
    <li class=${item.supported ? "probe-item is-supported" : "probe-item is-unsupported"} title=${item.detail}>
      <span class="probe-dot" aria-hidden="true">${item.supported ? "✓" : "✕"}</span>
      <code class="probe-name">${item.name}</code>
      <span class="probe-status">${item.supported ? "Yes" : "No"}</span>
    </li>
  `;
}
