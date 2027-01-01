import { html, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { combineLatest, map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import { formatBytes, formatDurationMs } from "./manifest";
import "./recordings-panel.component.css";
import { buildFfmpegCommandHint, isIdentityTransform } from "./transform";
import type { RecordedArtifact, SessionManifest } from "./types";

export interface RecordingsPanelProps {
  readonly artifacts$: Observable<readonly RecordedArtifact[]>;
  readonly latestManifest$: Observable<SessionManifest | null>;
  readonly onDownloadArtifact: (artifact: RecordedArtifact) => void;
  readonly onDeleteArtifact: (id: string) => void;
  readonly onDownloadManifest: () => void;
  readonly onClearAll: () => void;
}

export const RecordingsPanel = component((props: RecordingsPanelProps) => {
  const summaryText$ = props.artifacts$.pipe(
    map((items) => {
      const totalBytes = items.reduce((acc, item) => acc + item.sizeBytes, 0);
      return `${items.length} file${items.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)}`;
    }),
  );

  const hasArtifacts$ = props.artifacts$.pipe(map((items) => items.length > 0));
  const hasManifest$ = props.latestManifest$.pipe(map((m) => m !== null));

  const listView$ = combineLatest([props.artifacts$]).pipe(
    map(([items]) =>
      items.length === 0
        ? html`<p class="empty-recordings">No recordings yet. Arm one or more surfaces and click <strong>Record All Armed</strong>.</p>`
        : html`
            <div class="artifacts-list">
              ${repeat(
                items,
                (item) => item.id,
                (item) => renderArtifactCard(item, props.onDownloadArtifact, props.onDeleteArtifact),
              )}
            </div>
          `,
    ),
  );

  return html`
    <section class="recordings-panel">
      <div class="recordings-toolbar">
        <span class="recordings-summary">${observe(summaryText$)}</span>
        <div class="toolbar-actions">
          <button
            ?disabled=${observe(hasManifest$.pipe(map((ok) => !ok)))}
            @click=${() => props.onDownloadManifest()}
            title="Download latest session-manifest.json"
          >
            Manifest JSON
          </button>
          <button ?disabled=${observe(hasArtifacts$.pipe(map((ok) => !ok)))} @click=${() => props.onClearAll()}>Clear All</button>
        </div>
      </div>

      ${observe(listView$)}
    </section>
  `;
});

function renderArtifactCard(item: RecordedArtifact, onDownload: (artifact: RecordedArtifact) => void, onDelete: (id: string) => void) {
  const hasTransform = !isIdentityTransform(item.transform);
  const ffmpegCmd = item.kind !== "audio" && item.transformMode === "raw" ? buildFfmpegCommandHint(item.filename, item.transform) : null;

  return html`
    <article class="artifact-card">
      <header class="artifact-header">
        <div class="artifact-title">
          <strong>${item.surfaceLabel}</strong>
          <span class=${`kind-badge is-${item.kind}`}>${item.kind.toUpperCase()}</span>
          ${item.savedToDisk ? html`<span class="disk-badge">DISK</span>` : nothing}
          ${item.endedEarly ? html`<span class="warn-badge">ENDED EARLY</span>` : nothing}
        </div>
        <div class="artifact-actions">
          <button ?disabled=${!item.blobUrl} @click=${() => onDownload(item)}>Download</button>
          <button class="btn-del" @click=${() => onDelete(item.id)}>Delete</button>
        </div>
      </header>

      <div class="artifact-filename" title=${item.filename}><code>${item.filename}</code></div>

      ${
        item.blobUrl
          ? item.kind === "audio"
            ? html`<audio controls preload="metadata" src=${item.blobUrl}></audio>`
            : html`<video controls preload="metadata" src=${item.blobUrl}></video>`
          : html`<div class="no-preview">Preview unavailable</div>`
      }

      <div class="artifact-meta">
        <span>${item.displaySurface}</span>
        ${item.kind !== "audio" && item.width > 0 ? html`<span>${item.width}×${item.height}</span>` : nothing}
        ${item.frameRate ? html`<span>${item.frameRate}fps</span>` : nothing}
        <span>${formatDurationMs(item.durationMs)}</span>
        <span>${formatBytes(item.sizeBytes)}</span>
        ${item.kind !== "audio" && item.totalFrames > 0 ? html`<span>drop ${item.droppedFrames}/${item.totalFrames}</span>` : nothing}
      </div>

      <div class="artifact-mime"><code>${item.mimeType || "default"}</code></div>

      ${
        item.kind !== "audio" && hasTransform
          ? html`
              <div class="transform-meta">
                <div>
                  Transform (${item.transformMode}):
                  <code>flipH=${String(item.transform.flipH)} flipV=${String(item.transform.flipV)} rot=${item.transform.rotate}°</code>
                </div>
                ${
                  item.ffmpegFilter
                    ? html`<div class="ffmpeg-hint"><code>-vf "${item.ffmpegFilter}"</code></div>`
                    : html`<div class="ffmpeg-hint">Baked into video frames</div>`
                }
                ${ffmpegCmd ? html`<pre class="ffmpeg-cmd">${ffmpegCmd}</pre>` : nothing}
              </div>
            `
          : nothing
      }
    </article>
  `;
}
