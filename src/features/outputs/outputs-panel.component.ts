import { html, nothing, svg } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { combineLatest, map } from "rxjs";
import { formatBytes, formatClockTime, formatDuration } from "../../shared/format";
import { component, observe } from "../../ui-kit";
import { countOutputMediaFiles, type OutputFeedItem, type RecordedStem, type RecordedTake } from "./output-feed";
import type { OutputsController } from "./outputs-controller";
import "./outputs-panel.component.css";

const DEFAULT_WAVEFORM_BARS: readonly number[] = Array.from({ length: 40 }, () => 0.08);

export interface OutputsPanelProps {
  readonly outputs: OutputsController;
  readonly canBatchExport: boolean;
}

export const OutputsPanel = component((props: OutputsPanelProps) => {
  const { outputs } = props;
  const hasAnyOutput$ = outputs.items$.pipe(map((items) => items.length > 0));

  const headerView$ = combineLatest([outputs.items$, outputs.exportFolderName$, outputs.exportingStatus$]).pipe(
    map(([items, folderName, exportStatus]) => {
      const counts = countOutputMediaFiles(items);
      const exportLabel = exportStatus ?? "Export All";
      const exportTitle = folderName ? `Export all recordings and photos to ${folderName}` : "Export all recordings and photos into a local folder";

      return html`
        <div class="block-head">
          <div class="head-title">
            <strong>Outputs (${counts.totalFiles})</strong>
            <span class="mono muted">${formatBytes(counts.totalBytes)}</span>
          </div>

          <div class="head-actions">
            ${
              props.canBatchExport
                ? html`
                    <button
                      type="button"
                      ?disabled=${exportStatus !== null}
                      title=${exportTitle}
                      @click=${() => void outputs.exportItems(outputs.items$.value)}
                    >
                      ${exportLabel}
                    </button>
                  `
                : nothing
            }
            <button type="button" title="Delete all recorded videos, audio, and photos" @click=${() => void outputs.clearAll()}>Clear All</button>
          </div>
        </div>
      `;
    }),
  );

  const renderStemThumbnail = (stem: RecordedStem) => {
    const duration = formatDuration(stem.durationMs);
    if (stem.trackKind === "audio") {
      return html`
        <button type="button" class="thumb-btn" title=${`Open and play ${stem.filename} in a new tab`} @click=${() => outputs.openStem(stem)}>
          ${renderWaveformThumb(stem.waveformPeaks)}
          <span class="thumb-play" aria-hidden="true">▶</span>
          <span class="thumb-badge mono">${duration}</span>
        </button>
      `;
    }

    return html`
      <button type="button" class="thumb-btn" title=${`Open and play ${stem.filename} in a new tab`} @click=${() => outputs.openStem(stem)}>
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

  const renderStemRow = (take: RecordedTake, stem: RecordedStem, singleStemTake: boolean, item: OutputFeedItem) => html`
    <div class="media-row">
      ${renderStemThumbnail(stem)}

      <div class="media-meta">
        <span class="mono filename" title=${stem.filename}>${stem.filename}</span>
        <span class="mono muted">
          ${stem.trackKind === "audio" ? "Audio" : "Video"} · ${formatDuration(stem.durationMs)} · ${formatBytes(stem.sizeBytes)}
          ${stem.width && stem.height ? ` · ${stem.width}×${stem.height}` : ""} ${stem.sampleRate ? ` · ${Math.round(stem.sampleRate / 100) / 10} kHz` : ""}
        </span>
      </div>

      <div class="media-actions">
        <button type="button" @click=${() => void outputs.downloadStem(stem)}>Download</button>
        ${
          singleStemTake
            ? html`
                ${props.canBatchExport ? html`<button type="button" @click=${() => void outputs.exportItems([item])}>Export</button>` : nothing}
                <button type="button" title="Download session metadata" @click=${() => outputs.downloadManifest(take)}>Metadata</button>
                <button type="button" title="Delete recording" @click=${() => void outputs.deleteOutput(take.sessionId)}>Delete</button>
              `
            : html`<button type="button" class="btn-icon" title="Remove track" @click=${() => void outputs.deleteStem(take.sessionId, stem.id)}>×</button>`
        }
      </div>
    </div>
  `;

  const renderPhotoRow = (item: OutputFeedItem & { readonly kind: "photo" }) => {
    const photo = item.photo;
    return html`
      <li class="feed-entry">
        <div class="media-row">
          <button type="button" class="thumb-btn" title=${`Open full-resolution ${photo.filename} in a new tab`} @click=${() => outputs.openPhoto(photo)}>
            ${
              photo.thumbnailDataUrl
                ? html`<img src=${photo.thumbnailDataUrl} alt=${photo.filename} width="96" height="54" />`
                : html`<span class="thumb-fallback mono muted">Photo</span>`
            }
          </button>

          <div class="media-meta">
            <span class="mono filename" title=${photo.filename}>${photo.filename}</span>
            <span class="mono muted">
              ${photo.width}×${photo.height} · ${photo.sizeBytes > 0 ? formatBytes(photo.sizeBytes) : "saving…"} · ${formatClockTime(item.createdAtMs)}
            </span>
          </div>

          <div class="media-actions">
            <button type="button" @click=${() => void outputs.downloadPhoto(photo)}>Download</button>
            ${props.canBatchExport ? html`<button type="button" @click=${() => void outputs.exportItems([item])}>Export</button>` : nothing}
            <button type="button" title="Delete photo" @click=${() => void outputs.deleteOutput(item.id)}>Delete</button>
          </div>
        </div>
      </li>
    `;
  };

  const renderTakeEntry = (item: OutputFeedItem & { readonly kind: "take" }) => {
    const take = item.take;
    if (take.stems.length === 1) {
      return html`<li class="feed-entry">${renderStemRow(take, take.stems[0], true, item)}</li>`;
    }

    const takeBytes = take.stems.reduce((sum, s) => sum + s.sizeBytes, 0);
    return html`
      <li class="feed-entry">
        <div class="take-head">
          <span class="mono muted">
            Take ${take.sessionId} · ${formatDuration(take.durationMs)} · ${take.stems.length} tracks · ${formatBytes(takeBytes)}
          </span>
          <div class="media-actions">
            ${props.canBatchExport ? html`<button type="button" @click=${() => void outputs.exportItems([item])}>Export Take</button>` : nothing}
            <button type="button" title="Download session metadata" @click=${() => outputs.downloadManifest(take)}>Metadata</button>
            <button type="button" title="Delete entire take" @click=${() => void outputs.deleteOutput(item.id)}>Delete</button>
          </div>
        </div>

        <div class="take-stems">${take.stems.map((stem) => renderStemRow(take, stem, false, item))}</div>
      </li>
    `;
  };

  const feedView$ = outputs.items$.pipe(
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

  return html`<section class="outputs-panel" ?hidden=${observe(hasAnyOutput$.pipe(map((v) => !v)))}>${observe(headerView$)} ${observe(feedView$)}</section>`;
});

function renderWaveformThumb(peaks: readonly number[] | undefined) {
  const bars = peaks && peaks.length > 0 ? peaks : DEFAULT_WAVEFORM_BARS;
  const width = 96;
  const height = 54;
  const midY = height / 2;
  const padX = 5;
  const step = (width - padX * 2) / bars.length;
  const barW = Math.max(1, step * 0.65);

  return svg`
    <svg class="waveform-svg" viewBox="0 0 96 54" width="96" height="54" aria-hidden="true">
      <line x1="4" y1="27" x2="92" y2="27" stroke="var(--border)" stroke-width="1" />
      ${bars.map((peak, i) => {
        const clamped = Math.max(0.06, Math.min(1, peak));
        const halfH = Math.max(1.5, clamped * (height * 0.4));
        const x = padX + i * step;
        return svg`<rect x=${x.toFixed(1)} y=${(midY - halfH).toFixed(1)} width=${barW.toFixed(1)} height=${(halfH * 2).toFixed(1)} fill="var(--fg)" fill-opacity="0.82" />`;
      })}
    </svg>
  `;
}
