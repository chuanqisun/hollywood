import { html, nothing } from "lit-html";
import { BehaviorSubject, map, of, switchMap, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import "./technical-details.component.css";

export interface TechnicalDetailsProps {
  readonly summary?: string;
  readonly data$: Observable<unknown>;
}

/**
 * Collapsible JSON inspector owning its own open state so serialization
 * only runs while expanded.
 */
export const TechnicalDetails = component((props: TechnicalDetailsProps) => {
  const open$ = new BehaviorSubject(false);

  const content$ = open$.pipe(
    switchMap((open) => (open ? props.data$.pipe(map((data) => html`<pre class="mono raw-json">${JSON.stringify(data, null, 2)}</pre>`)) : of(nothing))),
  );

  return html`
    <details class="technical-details" @toggle=${(e: Event) => open$.next((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>${props.summary ?? "Technical Details"}</summary>
      ${observe(content$)}
    </details>
  `;
});
