import { html, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import { isDirectoryPickerSupported } from "./capture-pipeline";
import { formatByteSize } from "./capture-utils";
import { formatTransformSummary, isIdentityTransform } from "./transform";
import type { CapturedPhoto } from "./types";
import "./gallery.component.css";

export interface GalleryProps {
  readonly photos$: Observable<readonly CapturedPhoto[]>;
  readonly exportStatus$: Observable<string | null>;
  readonly onInspect: (photoId: string) => void;
  readonly onDownload: (photo: CapturedPhoto) => void;
  readonly onDelete: (photoId: string) => void;
  readonly onSaveAllToFolder: () => void;
  readonly onDownloadManifest: () => void;
  readonly onClearAll: () => void;
}

export const GalleryComponent = component((props: GalleryProps) => {
  const dirPickerAvailable = isDirectoryPickerSupported();

  const countLabel$ = props.photos$.pipe(
    map((photos) => {
      const totalBytes = photos.reduce((acc, p) => acc + p.byteSize, 0);
      return photos.length === 0 ? "0 photos" : `${photos.length} photo${photos.length === 1 ? "" : "s"} · ${formatByteSize(totalBytes)}`;
    }),
  );

  const isEmpty$ = props.photos$.pipe(map((photos) => photos.length === 0));
  const disableFolderExport$ = props.photos$.pipe(map((photos) => photos.length === 0 || !dirPickerAvailable));

  const statusBanner$ = props.exportStatus$.pipe(map((msg) => (msg ? html`<div class="gallery-status">${msg}</div>` : nothing)));

  const list$ = props.photos$.pipe(
    map((photos) =>
      photos.length === 0
        ? html`<p class="gallery-empty">Captured photos will appear here. Click <strong>Snap Photo</strong> or press <kbd>Space</kbd>.</p>`
        : html`
            <ul class="photo-grid">
              ${repeat(
                photos,
                (photo) => photo.id,
                (photo) => renderPhotoCard(photo, props.onInspect, props.onDownload, props.onDelete),
              )}
            </ul>
          `,
    ),
  );

  return html`
    <aside class="gallery-component">
      <header class="gallery-header">
        <div class="gallery-title-row">
          <h2>Captured Photos</h2>
          <span class="gallery-count">${observe(countLabel$)}</span>
        </div>

        <div class="gallery-actions">
          <button
            type="button"
            ?disabled=${observe(disableFolderExport$)}
            title=${dirPickerAvailable ? "Write all photos and manifest.json to a local folder" : "window.showDirectoryPicker is unavailable in this browser"}
            @click=${props.onSaveAllToFolder}
          >
            Save All to Folder
          </button>
          <button type="button" ?disabled=${observe(isEmpty$)} @click=${props.onDownloadManifest}>Download Metadata Manifest (JSON)</button>
          <button type="button" class="is-danger" ?disabled=${observe(isEmpty$)} @click=${props.onClearAll}>Clear Gallery</button>
        </div>

        ${observe(statusBanner$)}
      </header>

      <div class="gallery-scroll">${observe(list$)}</div>
    </aside>
  `;
});

function renderPhotoCard(photo: CapturedPhoto, onInspect: (id: string) => void, onDownload: (photo: CapturedPhoto) => void, onDelete: (id: string) => void) {
  const hasTransform = !isIdentityTransform(photo.transform);
  return html`
    <li class="photo-card">
      <button type="button" class="thumb-btn" @click=${() => onInspect(photo.id)} title="Click to inspect full resolution & metadata">
        <img src=${photo.objectUrl} alt=${`${photo.cameraLabel} thumbnail`} loading="lazy" />
        <span class="thumb-engine">${photo.actualEngine}</span>
        ${photo.burstTotal && photo.burstTotal > 1 ? html`<span class="thumb-burst">${photo.burstIndex}/${photo.burstTotal}</span>` : nothing}
      </button>

      <div class="photo-info">
        <div class="photo-cam" title=${photo.cameraLabel}>${photo.cameraLabel}</div>
        <div class="photo-specs">
          <code>${photo.width}×${photo.height}</code>
          <span>${photo.mimeType.replace("image/", "").toUpperCase()}</span>
          <span>${formatByteSize(photo.byteSize)}</span>
        </div>
        ${
          hasTransform
            ? html` <div class="photo-transform">${formatTransformSummary(photo.transform)} · ${photo.transformAppliedToFile ? "Baked" : "Raw + meta"}</div> `
            : nothing
        }
        <div class="photo-card-actions">
          <button type="button" @click=${() => onInspect(photo.id)}>Inspect</button>
          <button type="button" @click=${() => onDownload(photo)}>Download</button>
          <button type="button" class="is-danger" @click=${() => onDelete(photo.id)}>Delete</button>
        </div>
      </div>
    </li>
  `;
}
