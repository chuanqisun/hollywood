import { html } from "lit-html";
import { component } from "../../ui-kit";
import { PROBED_DISPLAY_CONSTRAINTS } from "./capabilities";
import "./capability-probe.component.css";
import type { CapabilityReport } from "./types";

export interface CapabilityProbeProps {
  readonly capabilities: CapabilityReport;
}

export const CapabilityProbe = component((props: CapabilityProbeProps) => {
  const cap = props.capabilities;
  const cc = cap.captureController;

  const coreApis: readonly { readonly name: string; readonly supported: boolean }[] = [
    { name: "mediaDevices.getDisplayMedia", supported: cap.getDisplayMedia },
    { name: "CropTarget.fromElement (Region)", supported: cap.regionCapture },
    { name: "RestrictionTarget.fromElement (Elem)", supported: cap.elementCapture },
    { name: "VideoEncoder (WebCodecs)", supported: cap.webCodecsVideoEncoder },
    { name: "window.showDirectoryPicker", supported: cap.showDirectoryPicker },
    { name: "navigator.storage.getDirectory (OPFS)", supported: cap.opfs },
  ];

  const controllerMethods: readonly { readonly name: string; readonly supported: boolean }[] = [
    { name: "window.CaptureController", supported: cc.supported },
    { name: "setFocusBehavior", supported: cc.setFocusBehavior },
    { name: "zoomLevel", supported: cc.zoomLevel },
    { name: "getSupportedZoomLevels", supported: cc.getSupportedZoomLevels },
    { name: "increaseZoomLevel", supported: cc.increaseZoomLevel },
    { name: "decreaseZoomLevel", supported: cc.decreaseZoomLevel },
    { name: "resetZoomLevel", supported: cc.resetZoomLevel },
    { name: "forwardWheel", supported: cc.forwardWheel },
  ];

  return html`
    <section class="capability-probe">
      <div class="probe-group">
        <h3>Core Capture &amp; Storage APIs</h3>
        <ul class="probe-list">
          ${coreApis.map(
            (item) => html`
              <li>
                <code>${item.name}</code>
                ${renderSupportPill(item.supported)}
              </li>
            `,
          )}
        </ul>
      </div>

      <div class="probe-group">
        <h3>CaptureController Prototype</h3>
        <ul class="probe-list">
          ${controllerMethods.map(
            (item) => html`
              <li>
                <code>${item.name}</code>
                ${renderSupportPill(item.supported)}
              </li>
            `,
          )}
        </ul>
      </div>

      <div class="probe-group">
        <h3><code>getSupportedConstraints()</code></h3>
        <ul class="probe-list">
          ${PROBED_DISPLAY_CONSTRAINTS.map(
            (key) => html`
              <li>
                <code>${key}</code>
                ${renderSupportPill(cap.supportedConstraints[key])}
              </li>
            `,
          )}
        </ul>
      </div>

      <div class="probe-group">
        <h3><code>MediaRecorder.isTypeSupported()</code> (Video)</h3>
        <ul class="probe-list">
          ${cap.videoCodecs.map(
            (codec) => html`
              <li>
                <span class="codec-cell">
                  <code>${codec.mimeType}</code>
                </span>
                ${renderSupportPill(codec.supported)}
              </li>
            `,
          )}
        </ul>
      </div>

      <div class="probe-group">
        <h3><code>MediaRecorder.isTypeSupported()</code> (Split Audio)</h3>
        <ul class="probe-list">
          ${cap.audioCodecs.map(
            (codec) => html`
              <li>
                <span class="codec-cell">
                  <code>${codec.mimeType}</code>
                </span>
                ${renderSupportPill(codec.supported)}
              </li>
            `,
          )}
        </ul>
      </div>
    </section>
  `;
});

function renderSupportPill(supported: boolean) {
  return html`<span class=${supported ? "pill is-yes" : "pill is-no"}>${supported ? "YES" : "NO"}</span>`;
}
