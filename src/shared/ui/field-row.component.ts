import { html, type TemplateResult } from "lit-html";
import "./field-row.component.css";

export interface FieldRowProps {
  readonly label: string | TemplateResult;
  readonly labelTitle?: string;
  readonly slider?: boolean;
  readonly asLabel?: boolean;
  readonly control: TemplateResult | unknown;
}

export function FieldRow(props: FieldRowProps): TemplateResult {
  const controlClass = props.slider ? "field-control is-slider" : "field-control";
  const labelNode = typeof props.label === "string" ? html`<span class="field-label" title=${props.labelTitle ?? ""}>${props.label}</span>` : props.label;

  if (props.asLabel) {
    return html`
      <label class="field-row">
        ${labelNode}
        <div class=${controlClass}>${props.control}</div>
      </label>
    `;
  }

  return html`
    <div class="field-row">
      ${labelNode}
      <div class=${controlClass}>${props.control}</div>
    </div>
  `;
}
