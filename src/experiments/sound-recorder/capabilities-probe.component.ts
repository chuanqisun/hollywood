import { html, nothing } from "lit-html";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import "./capabilities-probe.component.css";
import { PROBED_AUDIO_CONSTRAINTS } from "./capabilities-probe";
import { formatDeviceLabel } from "./device-manager";
import type { CapabilityReport, DeviceInventory } from "./types";

export interface CapabilitiesProbeProps {
  readonly report: CapabilityReport;
  readonly devices$: Observable<DeviceInventory>;
  readonly outputPickStatus$: Observable<string | null>;
  readonly onUnlockDevices: () => void;
  readonly onRefreshDevices: () => void;
  readonly onSelectAudioOutput: () => void;
}

const API_LABELS: ReadonlyArray<{ readonly key: keyof CapabilityReport["apis"]; readonly label: string }> = [
  { key: "audioContext", label: "AudioContext" },
  { key: "audioWorklet", label: "AudioWorklet" },
  { key: "audioContextSetSinkId", label: "AudioContext.setSinkId" },
  { key: "htmlMediaElementSetSinkId", label: "HTMLMediaElement.setSinkId" },
  { key: "selectAudioOutput", label: "mediaDevices.selectAudioOutput" },
  { key: "showDirectoryPicker", label: "window.showDirectoryPicker" },
  { key: "opfs", label: "OPFS (storage.getDirectory)" },
  { key: "audioEncoder", label: "AudioEncoder (WebCodecs)" },
  { key: "mediaRecorder", label: "MediaRecorder" },
  { key: "getDisplayMedia", label: "getDisplayMedia" },
];

export const CapabilitiesProbeComponent = component((props: CapabilitiesProbeProps) => {
  const supportedConstraintCount = PROBED_AUDIO_CONSTRAINTS.filter((k) => props.report.supportedConstraints[k]).length;
  const supportedMimeCount = props.report.mimeTypes.filter((m) => m.supported).length;
  const supportedApiCount = API_LABELS.filter((item) => props.report.apis[item.key]).length;

  const deviceSummary$ = props.devices$.pipe(
    map((inv) => `${inv.audioInputs.length} in / ${inv.audioOutputs.length} out${inv.permissionUnlocked ? "" : " (labels locked)"}`),
  );

  const devicesListView$ = props.devices$.pipe(
    map(
      (inv) => html`
        ${inv.error ? html`<p class="probe-error">${inv.error}</p>` : nothing}
        <div class="device-columns">
          <div class="device-column">
            <h4>Audio Inputs (${inv.audioInputs.length})</h4>
            ${
              inv.audioInputs.length === 0
                ? html`<p class="muted">No audioinput devices reported.</p>`
                : html`
                    <ul>
                      ${inv.audioInputs.map(
                        (dev, idx) => html`
                          <li>
                            <strong>${formatDeviceLabel(dev, idx, "Input")}</strong>
                            <small>${dev.deviceId || "(empty id)"}</small>
                          </li>
                        `,
                      )}
                    </ul>
                  `
            }
          </div>
          <div class="device-column">
            <h4>Audio Outputs (${inv.audioOutputs.length})</h4>
            ${
              inv.audioOutputs.length === 0
                ? html`<p class="muted">No audiooutput devices reported.</p>`
                : html`
                    <ul>
                      ${inv.audioOutputs.map(
                        (dev, idx) => html`
                          <li>
                            <strong>${formatDeviceLabel(dev, idx, "Output")}</strong>
                            <small>${dev.deviceId || "(empty id)"}</small>
                          </li>
                        `,
                      )}
                    </ul>
                  `
            }
          </div>
        </div>
        ${inv.lastUpdatedAt ? html`<p class="probe-meta">Last enumerated: ${inv.lastUpdatedAt} (live devicechange active)</p>` : nothing}
      `,
    ),
  );

  const outputStatusView$ = props.outputPickStatus$.pipe(map((status) => (status ? html`<p class="probe-status">${status}</p>` : nothing)));

  return html`
    <section class="capabilities-probe">
      <details open>
        <summary>
          <span class="summary-title">API Capability &amp; Device Probe</span>
          <span class="summary-badges">
            <span class="pill">Constraints ${supportedConstraintCount}/${PROBED_AUDIO_CONSTRAINTS.length}</span>
            <span class="pill">MIME ${supportedMimeCount}/${props.report.mimeTypes.length}</span>
            <span class="pill">APIs ${supportedApiCount}/${API_LABELS.length}</span>
            <span class="pill">${observe(deviceSummary$)}</span>
          </span>
        </summary>

        <div class="probe-body">
          <div class="probe-section">
            <div class="section-header">
              <h3>Devices (audioinput / audiooutput)</h3>
              <div class="section-actions">
                <button type="button" @click=${props.onUnlockDevices}>Unlock &amp; Refresh Devices</button>
                <button type="button" @click=${props.onRefreshDevices}>Refresh</button>
                ${
                  props.report.apis.selectAudioOutput
                    ? html`<button type="button" @click=${props.onSelectAudioOutput}>Pick Output (selectAudioOutput)</button>`
                    : nothing
                }
              </div>
            </div>
            ${observe(outputStatusView$)} ${observe(devicesListView$)}
          </div>

          <div class="probe-section">
            <h3>Supported Audio Constraints (getSupportedConstraints)</h3>
            <div class="flag-grid">
              ${PROBED_AUDIO_CONSTRAINTS.map((key) => {
                const ok = Boolean(props.report.supportedConstraints[key]);
                return html`
                  <span class=${ok ? "flag is-ok" : "flag is-no"}>
                    <span>${ok ? "✓" : "✕"}</span>
                    <code>${key}</code>
                  </span>
                `;
              })}
            </div>
          </div>

          <div class="probe-section">
            <h3>MediaRecorder MIME Support</h3>
            <div class="flag-grid">
              ${props.report.mimeTypes.map(
                (entry) => html`
                  <span class=${entry.supported ? "flag is-ok" : "flag is-no"}>
                    <span>${entry.supported ? "✓" : "✕"}</span>
                    <code>${entry.mimeType}</code>
                  </span>
                `,
              )}
            </div>
          </div>

          <div class="probe-section">
            <h3>Browser Audio / Routing / Storage APIs</h3>
            <div class="flag-grid">
              ${API_LABELS.map((item) => {
                const ok = props.report.apis[item.key];
                return html`
                  <span class=${ok ? "flag is-ok" : "flag is-no"}>
                    <span>${ok ? "✓" : "✕"}</span>
                    <code>${item.label}</code>
                  </span>
                `;
              })}
            </div>
          </div>
        </div>
      </details>
    </section>
  `;
});
