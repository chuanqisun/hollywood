import { html, nothing, type TemplateResult } from "lit-html";
import "./form-section.component.css";

export interface FormSectionProps {
  readonly title?: string;
  readonly action?: TemplateResult | typeof nothing;
  readonly content: TemplateResult | unknown;
}

export function FormSection(props: FormSectionProps): TemplateResult {
  return html`
    <section class="form-section">
      ${props.title || props.action ? html`<div class="section-head">${props.title ? html`<span>${props.title}</span>` : html`<span></span>`}${props.action ?? nothing}</div>` : nothing}
      ${props.content}
    </section>
  `;
}
