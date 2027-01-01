import { html } from "lit-html";
import { distinctUntilChanged, map, type Observable } from "rxjs";
import type { VideoTransform } from "../../../shared/media-types";
import { component, observe } from "../../../ui-kit";
import { rotateTransform, toggleFlipH, toggleFlipV } from "./transform";
import "./preview-transform-bar.component.css";

export interface PreviewTransformBarProps {
  readonly transform$: Observable<VideoTransform>;
  readonly onChange: (next: VideoTransform) => void;
}

export const PreviewTransformBar = component((props: PreviewTransformBarProps) => {
  const view$ = props.transform$.pipe(
    distinctUntilChanged((a, b) => a.flipH === b.flipH && a.flipV === b.flipV && a.rotation === b.rotation),
    map((transform) => {
      const isRotated = transform.rotation !== 0;
      return html`
        <div class="preview-transform-bar" @pointerdown=${(e: Event) => e.stopPropagation()}>
          <button
            type="button"
            class=${transform.flipH ? "is-on" : ""}
            aria-pressed=${String(transform.flipH)}
            title=${transform.flipH ? "Horizontal flip is on (click to turn off)" : "Flip horizontally"}
            @click=${() => props.onChange(toggleFlipH(transform))}
          >
            Flip H
          </button>

          <button
            type="button"
            class=${transform.flipV ? "is-on" : ""}
            aria-pressed=${String(transform.flipV)}
            title=${transform.flipV ? "Vertical flip is on (click to turn off)" : "Flip vertically"}
            @click=${() => props.onChange(toggleFlipV(transform))}
          >
            Flip V
          </button>

          <button
            type="button"
            class=${isRotated ? "is-on" : ""}
            aria-pressed=${String(isRotated)}
            title="Rotate 90° clockwise per click"
            @click=${() => props.onChange(rotateTransform(transform, 90))}
          >
            ${isRotated ? `Rotate ${transform.rotation}°` : "Rotate"}
          </button>
        </div>
      `;
    }),
  );

  return html`${observe(view$)}`;
});
