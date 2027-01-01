import { html } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, interval, map, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import "./region-lab.component.css";
import type { CapabilityReport } from "./types";

export interface RegionLabProps {
  readonly capabilities: CapabilityReport;
  readonly onTargetElement: (el: HTMLElement | null) => void;
}

export const RegionLab = component((props: RegionLabProps) => {
  const tick$ = new BehaviorSubject(0);
  const tickerEffect$ = interval(250).pipe(tap((n) => tick$.next(n + 1)));

  const counterText$ = tick$.pipe(map((n) => String(n).padStart(4, "0")));
  const progressPct$ = tick$.pipe(map((n) => `${(n * 5) % 100}%`));
  const clockText$ = tick$.pipe(map(() => new Date().toLocaleTimeString()));

  const supportNote =
    props.capabilities.regionCapture || props.capabilities.elementCapture
      ? `CropTarget: ${props.capabilities.regionCapture ? "yes" : "no"} · RestrictionTarget: ${props.capabilities.elementCapture ? "yes" : "no"}`
      : "CropTarget & RestrictionTarget unsupported in this browser";

  const template = html`
    <section class="region-lab">
      <details>
        <summary>
          <span>Region / Element Capture Lab</span>
          <span class="lab-support-note">${supportNote}</span>
        </summary>

        <div class="lab-body">
          <p class="lab-hint">
            Capture this tab (enable <code>preferCurrentTab</code> or <code>selfBrowserSurface: include</code>), then click
            <strong>Crop to Lab</strong> (<code>cropTo</code>, includes overlapping badge) or <strong>Restrict to Lab</strong>
            (<code>restrictTo</code>, isolates target subtree only) on the tab's surface card.
          </p>

          <div class="lab-stage">
            <div
              class="lab-target-box"
              ${ref((el) => {
                props.onTargetElement((el as HTMLElement | undefined) ?? null);
              })}
            >
              <div class="target-header">
                <strong>Capture Target Box</strong>
                <code>${observe(clockText$)}</code>
              </div>
              <div class="target-counter">Frame tick #<span>${observe(counterText$)}</span></div>
              <div class="target-bar-track">
                <div class="target-bar-fill" style=${observe(progressPct$.pipe(map((w) => `width: ${w}`)))}></div>
              </div>
            </div>

            <div class="lab-occluder" title="Sibling element overlapping the target box to differentiate cropTo vs restrictTo">
              Occluding sibling (visible in cropTo, hidden in restrictTo)
            </div>
          </div>
        </div>
      </details>
    </section>
  `;

  return withEffect(template, tickerEffect$);
});
