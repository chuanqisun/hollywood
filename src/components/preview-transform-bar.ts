import { html } from "lit-html";
import { rotateTransform, toggleFlipH, toggleFlipV } from "../core/transform";
import type { VideoTransform } from "../core/types";

/**
 * Compact 3-button hover transform menu shared by Camera and Screen live previews.
 * - Flip H: toggles horizontal flip (on/off indicator)
 * - Flip V: toggles vertical flip (on/off indicator)
 * - Rotate: rotates 90° clockwise per click (on for 90°/180°/270°, off for 0°)
 */
export function renderPreviewTransformBar(transform: VideoTransform, onSetTransform: (next: VideoTransform) => void) {
  const isRotated = transform.rotation !== 0;

  return html`
    <div class="preview-transform-bar" @pointerdown=${(e: Event) => e.stopPropagation()}>
      <button
        type="button"
        class=${transform.flipH ? "is-on" : ""}
        aria-pressed=${String(transform.flipH)}
        title=${transform.flipH ? "Horizontal flip is on (click to turn off)" : "Flip horizontally"}
        @click=${() => onSetTransform(toggleFlipH(transform))}
      >
        Flip H
      </button>

      <button
        type="button"
        class=${transform.flipV ? "is-on" : ""}
        aria-pressed=${String(transform.flipV)}
        title=${transform.flipV ? "Vertical flip is on (click to turn off)" : "Flip vertically"}
        @click=${() => onSetTransform(toggleFlipV(transform))}
      >
        Flip V
      </button>

      <button
        type="button"
        class=${isRotated ? "is-on" : ""}
        aria-pressed=${String(isRotated)}
        title="Rotate 90° clockwise per click"
        @click=${() => onSetTransform(rotateTransform(transform, 90))}
      >
        ${isRotated ? `Rotate ${transform.rotation}°` : "Rotate"}
      </button>
    </div>
  `;
}
