import { html, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { combineLatest, map, type Observable } from "rxjs";
import { formatBytes, formatDuration } from "../core/manifest";
import type { CapturedPhoto, RecordedTake } from "../core/types";
import { component, observe } from "../ui-kit";
import "./outputs-panel.component.css";

export interface OutputsPanelProps {
  readonly takes$: Observable<readonly RecordedTake[]>;
  readonly photos$: Observable<readonly CapturedPhoto[]>;
  readonly hasOutputFolder$: Observable<boolean>;
  readonly onDownloadStem: (url: string, filename: string) => void;
  readonly onDownloadManifest: (manifestJson: string, sessionId: string) => void;
  readonly onDeleteTake: (sessionId: string) => void;
  readonly onClearTakes: () => void;
  readonly onDownloadPhoto: (photo: CapturedPhoto) => void;
  readonly onSaveAllPhotosToFolder: () => void;
  readonly onDeletePhoto: (photoId: string) => void;
  readonly onClearPhotos: () => void;
}

export const OutputsPanel = component((props: OutputsPanelProps) => {
  const hasAnyOutput$ = combineLatest([props.takes$, props.photos$]).pipe(map(([t, p]) => t.length > 0 || p.length > 0));

  const takesView$ = props.takes$.pipe(
    map((takes) =>
      takes.length === 0
        ? nothing
        : html`
            <div class="output-block">
              <div class="block-head">
                <strong>Recorded Takes (${takes.length})</strong>
                <button type="button" @click=${props.onClearTakes}>Clear Takes</button>
              </div>

              ${repeat(
                takes,
                (take) => take.sessionId,
                (take) => html`
                  <div class="take-group">
                    <div class="take-head">
                      <span class="mono">
                        ${take.sessionId} · ${formatDuration(take.durationMs)} · ${take.stems.length} stem${take.stems.length === 1 ? "" : "s"}
                        ${take.outputFolderName ? `· saved to ${take.outputFolderName}` : ""}
                      </span>
                      <div class="take-actions">
                        <button
                          type="button"
                          title="Download JavaScript Object Notation session metadata manifest"
                          @click=${() => props.onDownloadManifest(take.manifestJson, take.sessionId)}
                        >
                          Manifest <abbr title="JavaScript Object Notation">JSON</abbr>
                        </button>
                        <button type="button" @click=${() => props.onDeleteTake(take.sessionId)}>Delete</button>
                      </div>
                    </div>

                    <ul class="stem-list">
                      ${take.stems.map(
                        (stem) => html`
                          <li class="stem-row">
                            <div class="stem-meta">
                              <span class="mono">${stem.filename}</span>
                              <span class="mono muted">
                                ${stem.trackKind} · ${formatBytes(stem.sizeBytes)} · ${stem.mimeType}
                                ${
                                  stem.ffmpegFilter
                                    ? html` ·
                                        <span title="FFmpeg video filter command for applying preview flip/rotation in post-processing"
                                          >ffmpeg -vf "${stem.ffmpegFilter}"</span
                                        >`
                                    : nothing
                                }
                              </span>
                            </div>

                            <div class="stem-actions">
                              ${
                                stem.objectUrl
                                  ? html` <button type="button" @click=${() => props.onDownloadStem(stem.objectUrl!, stem.filename)}>Download</button> `
                                  : html`<span class="muted">Saved to disk</span>`
                              }
                            </div>

                            ${
                              stem.objectUrl
                                ? html`
                                    <details class="stem-preview">
                                      <summary>Preview</summary>
                                      ${
                                        stem.trackKind === "audio"
                                          ? html`<audio controls src=${stem.objectUrl}></audio>`
                                          : html`<video controls src=${stem.objectUrl}></video>`
                                      }
                                    </details>
                                  `
                                : nothing
                            }
                          </li>
                        `,
                      )}
                    </ul>
                  </div>
                `,
              )}
            </div>
          `,
    ),
  );

  const photosView$ = combineLatest([props.photos$, props.hasOutputFolder$]).pipe(
    map(([photos, hasFolder]) =>
      photos.length === 0
        ? nothing
        : html`
            <div class="output-block">
              <div class="block-head">
                <strong>Still Photos (${photos.length})</strong>
                <div class="take-actions">
                  ${hasFolder ? html`<button type="button" @click=${props.onSaveAllPhotosToFolder}>Save All to Folder</button>` : nothing}
                  <button type="button" @click=${props.onClearPhotos}>Clear Photos</button>
                </div>
              </div>

              <ul class="photo-list">
                ${repeat(
                  photos,
                  (p) => p.id,
                  (photo) => html`
                    <li class="photo-row">
                      <img src=${photo.objectUrl} alt=${photo.filename} width="64" height="36" />
                      <div class="stem-meta">
                        <span class="mono">${photo.filename}</span>
                        <span class="mono muted"> ${photo.width}×${photo.height} · ${formatBytes(photo.sizeBytes)} · ${photo.engineUsed} </span>
                      </div>
                      <div class="take-actions">
                        <button type="button" @click=${() => props.onDownloadPhoto(photo)}>Download</button>
                        <button type="button" @click=${() => props.onDeletePhoto(photo.id)}>Delete</button>
                      </div>
                    </li>
                  `,
                )}
              </ul>
            </div>
          `,
    ),
  );

  return html` <section class="outputs-panel" ?hidden=${observe(hasAnyOutput$.pipe(map((v) => !v)))}>${observe(takesView$)} ${observe(photosView$)}</section> `;
});
