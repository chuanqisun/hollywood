import { html, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import type { RecordedClip } from "./camera-types";
import { formatBytes, formatDuration } from "./session-manifest";
import { formatTransformSummary } from "./transform-math";
import "./recordings-panel.component.css";

export interface RecordingsPanelProps {
  readonly clips$: Observable<readonly RecordedClip[]>;
  readonly hasManifest$: Observable<boolean>;
  readonly lastManifestSavedToFolder$: Observable<boolean>;
  readonly onDownloadClip: (clip: RecordedClip) => void;
  readonly onDeleteClip: (clipId: string) => void;
  readonly onClearAll: () => void;
  readonly onDownloadManifest: () => void;
}

export const RecordingsPanel = component((props: RecordingsPanelProps) => {
  const hasClips$ = props.clips$.pipe(map((clips) => clips.length > 0));

  const listView$ = props.clips$.pipe(
    map((clips) => {
      if (clips.length === 0) {
        return html`
          <div class="empty-state">
            <p>No recorded clips yet.</p>
            <p class="empty-sub">Open one or more cameras, arm them, and press <strong>Record Armed</strong>.</p>
          </div>
        `;
      }

      return html`
        <div class="clips-list">
          ${repeat(
            clips,
            (clip) => clip.id,
            (clip) => renderClipCard(clip, props.onDownloadClip, props.onDeleteClip),
          )}
        </div>
      `;
    }),
  );

  const manifestNote$ = props.lastManifestSavedToFolder$.pipe(
    map((saved) => (saved ? html`<span class="saved-note">Manifest auto-written to folder</span>` : nothing)),
  );

  return html`
    <div class="recordings-panel">
      <div class="panel-actions">
        <button type="button" ?disabled=${observe(props.hasManifest$.pipe(map((has) => !has)))} @click=${props.onDownloadManifest}>
          Download session-manifest.json
        </button>
        <button type="button" ?disabled=${observe(hasClips$.pipe(map((has) => !has)))} @click=${props.onClearAll}>Clear All</button>
      </div>

      ${observe(manifestNote$)} ${observe(listView$)}
    </div>
  `;
});

function renderClipCard(clip: RecordedClip, onDownload: (clip: RecordedClip) => void, onDelete: (clipId: string) => void) {
  const dims = clip.width > 0 && clip.height > 0 ? `${clip.width}×${clip.height}` : "—";
  const fps = clip.frameRate > 0 ? `${clip.frameRate.toFixed(1)} fps` : "—";
  const transformSummary = formatTransformSummary(clip.transform);

  return html`
    <article class="clip-card">
      <header class="clip-header">
        <div class="clip-title">
          <strong>${clip.cameraLabel}</strong>
          <code class="clip-filename" title=${clip.filename}>${clip.filename}</code>
        </div>
        <div class="clip-header-badges">
          <span class="pill ${clip.savedToFolder ? "is-folder" : ""}"> ${clip.savedToFolder ? "Folder" : "Memory"} </span>
          <span class="pill">${clip.transformMode.toUpperCase()}</span>
        </div>
      </header>

      ${
        clip.objectUrl
          ? html`<video class="clip-player" controls preload="metadata" src=${clip.objectUrl}></video>`
          : html`<div class="clip-no-preview">Saved directly to folder (inline preview unavailable)</div>`
      }

      <dl class="clip-meta">
        <div>
          <dt>Format</dt>
          <dd>${dims} @ ${fps}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>${formatDuration(clip.durationMs)}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>${formatBytes(clip.sizeBytes)}</dd>
        </div>
        <div>
          <dt>Codec</dt>
          <dd><code>${clip.mimeType}</code></dd>
        </div>
        <div>
          <dt>Transform</dt>
          <dd>${transformSummary} (${clip.transformMode})</dd>
        </div>
        <div>
          <dt>Audio</dt>
          <dd>${clip.hasAudio ? "Included" : "Video only"}</dd>
        </div>
      </dl>

      ${
        clip.ffmpegFilter
          ? html`
              <div class="ffmpeg-hint">
                <span>ffmpeg post-process:</span>
                <code>ffmpeg -i "${clip.filename}" -vf "${clip.ffmpegFilter}" -c:a copy "fixed_${clip.filename}"</code>
              </div>
            `
          : nothing
      }

      <footer class="clip-actions">
        <button type="button" ?disabled=${!clip.objectUrl && !clip.blob} @click=${() => onDownload(clip)}>Download</button>
        <button type="button" class="delete-btn" @click=${() => onDelete(clip.id)}>Delete</button>
      </footer>
    </article>
  `;
}
