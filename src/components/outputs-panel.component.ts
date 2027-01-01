import { html, nothing, svg } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { combineLatest, map, type Observable } from "rxjs";
import { formatBytes, formatDuration } from "../core/manifest";
import { countOutputMediaFiles } from "../core/output-feed";
import type { CapturedPhoto, OutputFeedItem, RecordedStem, RecordedTake } from "../core/types";
import { component, observe } from "../ui-kit";
import "./outputs-panel.component.css";

export interface OutputsPanelProps {
  readonly outputs$: Observable<readonly OutputFeedItem[]>;
  readonly exportFolderName$: Observable<string | null>;
  readonly exportingStatus$: Observable<string | null>;
  readonly canBatchExport: boolean;
  readonly onOpenStem: (stem: RecordedStem) => void;
  readonly onOpenPhoto: (photo: CapturedPhoto) => void;
  readonly onDownloadStem: (stem: RecordedStem) => void;
  readonly onDownloadPhoto: (photo: CapturedPhoto) => void;
  readonly onDownloadManifest: (take: RecordedTake) => void;
  readonly onExportAll: () => void;
  readonly onExportItem: (item: OutputFeedItem) => void;
  readonly onDeleteOutput: (id: string) => void;
  readonly onDeleteStem: (sessionId: string, stemId: string) => void;
  readonly onClearAll: () => void;
}

export const OutputsPanel = component((props: OutputsPanelProps) => {
  const hasAnyOutput$ = props.outputs$.pipe(map((items) => items.length > 0));

  const headerView$ = combineLatest([props.outputs$, props.exportFolderName$, props.exportingStatus$]).pipe(
    map(([items, folderName, exportStatus]) => {
      const counts = countOutputMediaFiles(items);
      const exportLabel = exportStatus ?? (folderName ? `Export All → ${folderName}` : "Export All to Folder");

      return html`
        <div class="block-head">
          <div class="head-title">
            <strong>Outputs (${counts.totalFiles})</strong>
            <span class="mono muted">
              ${formatBytes(counts.totalBytes)} ·
              <abbr title="Origin Private File System: recordings persist locally in browser storage across reloads until cleared">OPFS</abbr>
            </span>
          </div>

          <div class="head-actions">
            ${
              props.canBatchExport
                ? html`
                    <button
                      type="button"
                      ?disabled=${exportStatus !== null}
                      title="Stream all takes (in session subfolders with manifests) and photos directly from OPFS to a local folder using the File System Access API"
                      @click=${props.onExportAll}
                    >
                      ${exportLabel}
                    </button>
                  `
                : nothing
            }
            <button type="button" title="Delete all recorded videos, audio, and photos from local storage" @click=${props.onClearAll}>Clear All</button>
          </div>
        </div>
      `;
    }),
  );

  const renderWaveformThumb = (peaks: readonly number[] | undefined) => {
    const bars = peaks && peaks.length > 0 ? peaks : DEFAULT_WAVEFORM_BARS;
    const width = 96;
    const height = 54;
    const midY = height / 2;
    const padX = 5;
    const usableW = width - padX * 2;
    const step = usableW / bars.length;
    const barW = Math.max(1, step * 0.65);

    return svg`
      <svg class="waveform-svg" viewBox="0 0 96 54" width="96" height="54" aria-hidden="true">
        <line x1="4" y1="27" x2="92" y2="27" stroke="rgba(255,255,255,0.18)" stroke-width="1" />
        ${bars.map((peak, i) => {
          const clamped = Math.max(0.06, Math.min(1, peak));
          const halfH = Math.max(1.5, clamped * (height * 0.4));
          const x = padX + i * step;
          return svg`<rect x=${x.toFixed(1)} y=${(midY - halfH).toFixed(1)} width=${barW.toFixed(1)} height=${(halfH * 2).toFixed(1)} fill="rgba(228,228,231,0.85)" />`;
        })}
      </svg>
    `;
  };

  const renderStemThumbnail = (stem: RecordedStem) => {
    const duration = formatDuration(stem.durationMs);
    if (stem.trackKind === "audio") {
      return html`
        <button type="button" class="thumb-btn is-audio" title=${`Open and play ${stem.filename} in a new tab`} @click=${() => props.onOpenStem(stem)}>
          ${renderWaveformThumb(stem.waveformPeaks)}
          <span class="thumb-play" aria-hidden="true">▶</span>
          <span class="thumb-badge mono">${duration}</span>
        </button>
      `;
    }

    return html`
      <button type="button" class="thumb-btn is-video" title=${`Open and play ${stem.filename} in a new tab`} @click=${() => props.onOpenStem(stem)}>
        ${
          stem.thumbnailDataUrl
            ? html`<img src=${stem.thumbnailDataUrl} alt=${stem.filename} width="96" height="54" />`
            : html`<span class="thumb-fallback mono muted">VIDEO</span>`
        }
        <span class="thumb-play" aria-hidden="true">▶</span>
        <span class="thumb-badge mono">${duration}</span>
      </button>
    `;
  };

  const renderStemRow = (take: RecordedTake, stem: RecordedStem, options: { readonly singleStemTake: boolean; readonly item: OutputFeedItem }) => html`
    <div class="media-row">
      ${renderStemThumbnail(stem)}

      <div class="media-meta">
        <span class="mono filename" title=${stem.filename}>${stem.filename}</span>
        <span class="mono muted">
          ${stem.trackKind} · ${formatDuration(stem.durationMs)} · ${formatBytes(stem.sizeBytes)} · ${stem.mimeType}
          ${stem.width && stem.height ? ` · ${stem.width}×${stem.height}` : ""} ${stem.sampleRate ? ` · ${Math.round(stem.sampleRate / 100) / 10} kHz` : ""}
          ${
            stem.ffmpegFilter
              ? html` ·
                  <span title="FFmpeg video filter command for applying preview flip/rotation in post-processing">ffmpeg -vf "${stem.ffmpegFilter}"</span>`
              : nothing
          }
        </span>
      </div>

      <div class="media-actions">
        <button type="button" @click=${() => props.onDownloadStem(stem)}>Download</button>
        ${
          options.singleStemTake
            ? html`
                ${props.canBatchExport ? html`<button type="button" @click=${() => props.onExportItem(options.item)}>Export</button>` : nothing}
                <button type="button" title="Download JavaScript Object Notation session metadata manifest" @click=${() => props.onDownloadManifest(take)}>
                  <abbr title="JavaScript Object Notation">JSON</abbr>
                </button>
                <button type="button" title="Delete recording" @click=${() => props.onDeleteOutput(take.sessionId)}>Delete</button>
              `
            : html`<button type="button" title="Remove this stem" @click=${() => props.onDeleteStem(take.sessionId, stem.id)}>×</button>`
        }
      </div>
    </div>
  `;

  const renderPhotoRow = (item: OutputFeedItem & { readonly kind: "photo" }) => {
    const photo = item.photo;
    return html`
      <li class="feed-entry">
        <div class="media-row">
          <button
            type="button"
            class="thumb-btn is-photo"
            title=${`Open full-resolution ${photo.filename} in a new tab`}
            @click=${() => props.onOpenPhoto(photo)}
          >
            ${
              photo.thumbnailDataUrl
                ? html`<img src=${photo.thumbnailDataUrl} alt=${photo.filename} width="96" height="54" />`
                : html`<span class="thumb-fallback mono muted">PHOTO</span>`
            }
            <span class="thumb-badge mono">IMG</span>
          </button>

          <div class="media-meta">
            <span class="mono filename" title=${photo.filename}>${photo.filename}</span>
            <span class="mono muted">
              photo · ${photo.width}×${photo.height} · ${photo.sizeBytes > 0 ? formatBytes(photo.sizeBytes) : "encoding…"} · ${photo.engineUsed} ·
              ${formatClock(item.createdAtMs)}
            </span>
          </div>

          <div class="media-actions">
            <button type="button" @click=${() => props.onDownloadPhoto(photo)}>Download</button>
            ${props.canBatchExport ? html`<button type="button" @click=${() => props.onExportItem(item)}>Export</button>` : nothing}
            <button type="button" title="Delete photo" @click=${() => props.onDeleteOutput(item.id)}>Delete</button>
          </div>
        </div>
      </li>
    `;
  };

  const renderTakeEntry = (item: OutputFeedItem & { readonly kind: "take" }) => {
    const take = item.take;
    if (take.stems.length === 1) {
      return html`<li class="feed-entry">${renderStemRow(take, take.stems[0], { singleStemTake: true, item })}</li>`;
    }

    const takeBytes = take.stems.reduce((sum, s) => sum + s.sizeBytes, 0);
    return html`
      <li class="feed-entry is-take-group">
        <div class="take-head">
          <span class="mono muted">
            Take ${take.sessionId} · ${formatDuration(take.durationMs)} · ${take.stems.length} parallel stems · ${formatBytes(takeBytes)}
          </span>
          <div class="media-actions">
            ${props.canBatchExport ? html`<button type="button" @click=${() => props.onExportItem(item)}>Export Take</button>` : nothing}
            <button type="button" title="Download JavaScript Object Notation session metadata manifest" @click=${() => props.onDownloadManifest(take)}>
              Manifest <abbr title="JavaScript Object Notation">JSON</abbr>
            </button>
            <button type="button" title="Delete entire take" @click=${() => props.onDeleteOutput(item.id)}>Delete</button>
          </div>
        </div>

        <div class="take-stems">${take.stems.map((stem) => renderStemRow(take, stem, { singleStemTake: false, item }))}</div>
      </li>
    `;
  };

  const feedView$ = props.outputs$.pipe(
    map((items) =>
      items.length === 0
        ? nothing
        : html`
            <ul class="output-feed">
              ${repeat(
                items,
                (item) => item.id,
                (item) => (item.kind === "photo" ? renderPhotoRow(item) : renderTakeEntry(item)),
              )}
            </ul>
          `,
    ),
  );

  return html` <section class="outputs-panel" ?hidden=${observe(hasAnyOutput$.pipe(map((v) => !v)))}>${observe(headerView$)} ${observe(feedView$)}</section> `;
});

const DEFAULT_WAVEFORM_BARS: readonly number[] = Array.from({ length: 40 }, () => 0.08);

function formatClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
