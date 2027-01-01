import { html, type TemplateResult } from "lit-html";
import "./source-panel.component.css";

export interface SourcePanelProps {
  readonly className?: string;
  readonly preview: TemplateResult | unknown;
  readonly controls: TemplateResult | unknown;
}

export function SourcePanel(props: SourcePanelProps): TemplateResult {
  const classes = props.className ? `source-panel ${props.className}` : "source-panel";
  return html`
    <div class=${classes}>
      <div class="panel-preview-col">${props.preview}</div>
      <div class="panel-controls-col">${props.controls}</div>
    </div>
  `;
}
