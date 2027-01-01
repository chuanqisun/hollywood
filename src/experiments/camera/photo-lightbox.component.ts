import { html, nothing } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, combineLatest, EMPTY, fromEvent, map, switchMap, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { formatByteSize } from "./capture-utils";
import { formatTransformSummary, isIdentityTransform } from "./transform";
import type { CapturedPhoto } from "./types";
import "./photo-lightbox.component.css";

export interface PhotoLightboxProps {
  readonly photos$: Observable<readonly CapturedPhoto[]>;
  readonly selectedId$: Observable<string | null>;
  readonly onClose: () => void;
  readonly onSelectId: (id: string) => void;
  readonly onDownload: (photo: CapturedPhoto) => void;
  readonly onDelete: (id: string) => void;
}

const KEY_CAMERA_SETTINGS: readonly { readonly key: string; readonly label: string }[] = [
  { key: "width", label: "Track Width" },
  { key: "height", label: "Track Height" },
  { key: "frameRate", label: "Frame Rate" },
  { key: "focusMode", label: "Focus Mode" },
  { key: "focusDistance", label: "Focus Distance" },
  { key: "exposureMode", label: "Exposure Mode" },
  { key: "exposureTime", label: "Exposure Time" },
  { key: "exposureCompensation", label: "Exposure Comp" },
  { key: "iso", label: "ISO" },
  { key: "whiteBalanceMode", label: "White Balance" },
  { key: "colorTemperature", label: "Color Temp" },
  { key: "brightness", label: "Brightness" },
  { key: "contrast", label: "Contrast" },
  { key: "saturation", label: "Saturation" },
  { key: "sharpness", label: "Sharpness" },
  { key: "zoom", label: "Zoom" },
  { key: "pan", label: "Pan" },
  { key: "tilt", label: "Tilt" },
  { key: "torch", label: "Torch" },
  { key: "backgroundBlur", label: "Background Blur" },
  { key: "eyeGazeCorrection", label: "Eye Gaze" },
  { key: "faceFraming", label: "Face Framing" },
];

export const PhotoLightboxComponent = component((props: PhotoLightboxProps) => {
  const dialogEl$ = new BehaviorSubject<HTMLDialogElement | null>(null);

  const selection$ = combineLatest([props.photos$, props.selectedId$]).pipe(
    map(([photos, selectedId]) => {
      if (!selectedId) return null;
      const index = photos.findIndex((p) => p.id === selectedId);
      if (index < 0) return null;
      return {
        photo: photos[index],
        index,
        total: photos.length,
        prevId: index > 0 ? photos[index - 1].id : null,
        nextId: index < photos.length - 1 ? photos[index + 1].id : null,
      };
    }),
  );

  const syncDialogEffect$ = combineLatest([dialogEl$, selection$]).pipe(
    tap(([dialog, sel]) => {
      if (!dialog) return;
      if (sel && !dialog.open) {
        dialog.showModal();
      } else if (!sel && dialog.open) {
        dialog.close();
      }
    }),
  );

  const dialogCloseEffect$ = dialogEl$.pipe(
    switchMap((dialog) => {
      if (!dialog) return EMPTY;
      return fromEvent(dialog, "close").pipe(tap(() => props.onClose()));
    }),
  );

  const dialogKeyEffect$ = combineLatest([dialogEl$, selection$]).pipe(
    switchMap(([dialog, sel]) => {
      if (!dialog || !sel) return EMPTY;
      return fromEvent<KeyboardEvent>(dialog, "keydown").pipe(
        tap((e) => {
          if (e.key === "ArrowLeft" && sel.prevId) {
            e.preventDefault();
            props.onSelectId(sel.prevId);
          } else if (e.key === "ArrowRight" && sel.nextId) {
            e.preventDefault();
            props.onSelectId(sel.nextId);
          }
        }),
      );
    }),
  );

  const content$ = selection$.pipe(
    map((sel) => {
      if (!sel) return nothing;
      const { photo, index, total, prevId, nextId } = sel;
      const trackSettings = photo.settingsSnapshot.trackSettings;
      const photoSettings = photo.settingsSnapshot.photoSettings;

      const populatedTrackEntries = KEY_CAMERA_SETTINGS.filter(({ key }) => trackSettings && trackSettings[key] !== undefined && trackSettings[key] !== null);

      const transformModeText = isIdentityTransform(photo.transform)
        ? "None (raw)"
        : photo.transformAppliedToFile
          ? `${formatTransformSummary(photo.transform)} (baked into file)`
          : `${formatTransformSummary(photo.transform)} (metadata only — file is raw sensor capture)`;

      return html`
        <div class="lightbox-shell">
          <header class="lightbox-header">
            <div class="lightbox-title">
              <h2>${photo.cameraLabel}</h2>
              <span class="lightbox-filename"><code>${photo.filename}</code></span>
              <span class="lightbox-counter">${index + 1} / ${total}</span>
            </div>
            <div class="lightbox-actions">
              <button type="button" ?disabled=${!prevId} @click=${() => prevId && props.onSelectId(prevId)}>← Prev</button>
              <button type="button" ?disabled=${!nextId} @click=${() => nextId && props.onSelectId(nextId)}>Next →</button>
              <button type="button" class="is-primary" @click=${() => props.onDownload(photo)}>Download</button>
              <button
                type="button"
                class="is-danger"
                @click=${() => {
                  const fallbackId = nextId ?? prevId;
                  props.onDelete(photo.id);
                  if (fallbackId) {
                    props.onSelectId(fallbackId);
                  } else {
                    props.onClose();
                  }
                }}
              >
                Delete
              </button>
              <button type="button" @click=${props.onClose}>Close</button>
            </div>
          </header>

          <div class="lightbox-body">
            <div class="lightbox-preview">
              <img src=${photo.objectUrl} alt=${`${photo.cameraLabel} captured photo`} />
            </div>

            <aside class="lightbox-meta">
              <section class="meta-section">
                <h3>Capture Info</h3>
                <dl class="meta-list">
                  <dt>Camera</dt>
                  <dd>${photo.cameraLabel}</dd>
                  <dt>Capture Engine</dt>
                  <dd>
                    <code>${photo.actualEngine}</code>
                    ${photo.requestedEngine !== photo.actualEngine ? html` <span class="meta-note">(requested: ${photo.requestedEngine})</span>` : nothing}
                    ${photo.reencoded ? html` <span class="meta-note">· canvas encoded</span>` : html` <span class="meta-note">· raw blob</span>`}
                  </dd>
                  ${
                    photo.fallbackReason
                      ? html`
                          <dt>Fallback Reason</dt>
                          <dd class="meta-warn">${photo.fallbackReason}</dd>
                        `
                      : nothing
                  }
                  <dt>Dimensions</dt>
                  <dd>
                    <code>${photo.width} × ${photo.height}</code>
                    ${
                      photo.sourceWidth !== photo.width || photo.sourceHeight !== photo.height
                        ? html` <span class="meta-note">(source: ${photo.sourceWidth} × ${photo.sourceHeight})</span>`
                        : nothing
                    }
                  </dd>
                  <dt>MIME / Size</dt>
                  <dd><code>${photo.mimeType}</code> · ${formatByteSize(photo.byteSize)}</dd>
                  <dt>Transform</dt>
                  <dd>${transformModeText}</dd>
                  <dt>Captured At</dt>
                  <dd title=${photo.capturedAtIso}>${new Date(photo.capturedAtIso).toLocaleString()}</dd>
                  ${
                    photo.burstTotal && photo.burstTotal > 1
                      ? html`
                          <dt>Burst</dt>
                          <dd>Shot ${photo.burstIndex} of ${photo.burstTotal}</dd>
                        `
                      : nothing
                  }
                </dl>
              </section>

              <section class="meta-section">
                <h3>Camera Settings Snapshot</h3>
                ${
                  populatedTrackEntries.length > 0
                    ? html`
                        <dl class="meta-list">
                          ${populatedTrackEntries.map(
                            ({ key, label }) => html`
                              <dt>${label}</dt>
                              <dd><code>${formatSettingValue(trackSettings?.[key])}</code></dd>
                            `,
                          )}
                        </dl>
                      `
                    : html`<p class="meta-empty">No track settings reported.</p>`
                }
              </section>

              <section class="meta-section">
                <h3>Photo Settings Snapshot</h3>
                ${
                  photoSettings && Object.keys(photoSettings).length > 0
                    ? html`
                        <dl class="meta-list">
                          ${Object.entries(photoSettings).map(
                            ([key, val]) => html`
                              <dt>${key}</dt>
                              <dd><code>${formatSettingValue(val)}</code></dd>
                            `,
                          )}
                        </dl>
                      `
                    : html`<p class="meta-empty">No ImageCapture photoSettings reported.</p>`
                }
              </section>

              <details class="meta-raw">
                <summary>Full Settings JSON</summary>
                <pre>${JSON.stringify(photo.settingsSnapshot, null, 2)}</pre>
              </details>
            </aside>
          </div>
        </div>
      `;
    }),
  );

  const handleBackdropClick = (e: MouseEvent) => {
    if (e.target === dialogEl$.value) {
      props.onClose();
    }
  };

  const template = html`
    <dialog
      class="photo-lightbox-component"
      @click=${handleBackdropClick}
      ${ref((el) => {
        dialogEl$.next(el instanceof HTMLDialogElement ? el : null);
      })}
    >
      ${observe(content$)}
    </dialog>
  `;

  return withEffect(template, syncDialogEffect$, dialogCloseEffect$, dialogKeyEffect$);
});

function formatSettingValue(val: unknown): string {
  if (typeof val === "number") {
    return Number.isInteger(val) ? String(val) : Number(val.toFixed(3)).toString();
  }
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "string") return val;
  return JSON.stringify(val);
}
