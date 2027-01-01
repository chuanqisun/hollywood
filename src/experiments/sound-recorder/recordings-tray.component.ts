import { html, nothing } from "lit-html";
import { ref } from "lit-html/directives/ref.js";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, combineLatest, map, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { applyElementSinkId } from "./audio-graph";
import { formatBytes, formatDuration } from "./session-manifest";
import "./recordings-tray.component.css";
import type { RecordingSessionRecord, RecordingStem } from "./types";

interface StemAudioPlayerProps {
  readonly src: string;
  readonly sinkId$: Observable<string>;
}

const StemAudioPlayer = component((props: StemAudioPlayerProps) => {
  const audioEl$ = new BehaviorSubject<HTMLAudioElement | null>(null);

  const syncSinkEffect$ = combineLatest([audioEl$, props.sinkId$]).pipe(
    tap(([el, sinkId]) => {
      if (!el) return;
      void applyElementSinkId(el, sinkId);
    }),
  );

  const template = html`
    <audio class="stem-player" controls preload="metadata" src=${props.src} ${ref((el) => audioEl$.next((el as HTMLAudioElement | undefined) ?? null))}></audio>
  `;

  return withEffect(template, syncSinkEffect$);
});

export interface RecordingsTrayProps {
  readonly sessions$: Observable<readonly RecordingSessionRecord[]>;
  readonly globalSinkId$: Observable<string>;
  readonly onDownloadStem: (stem: RecordingStem) => void;
  readonly onDownloadManifest: (session: RecordingSessionRecord) => void;
  readonly onDeleteStem: (sessionId: string, stemId: string) => void;
  readonly onDeleteSession: (sessionId: string) => void;
  readonly onClearAll: () => void;
}

export const RecordingsTrayComponent = component((props: RecordingsTrayProps) => {
  const totalStems$ = props.sessions$.pipe(map((list) => list.reduce((sum, s) => sum + s.stems.length, 0)));
  const isEmpty$ = props.sessions$.pipe(map((list) => list.length === 0));

  const sessionsView$ = props.sessions$.pipe(
    map((sessions) =>
      sessions.length === 0
        ? html`<p class="empty-tray">No recordings yet. Arm one or more sources and click <strong>Record Armed</strong> to capture parallel stems.</p>`
        : html`
            <div class="session-list">
              ${repeat(
                sessions,
                (session) => session.sessionId,
                (session) => html`
                  <article class="session-group">
                    <header class="session-header">
                      <div class="session-title-block">
                        <strong>${session.sessionId}</strong>
                        <span class="session-meta">
                          ${formatDuration(session.durationMs)} • ${session.stems.length} stem${session.stems.length === 1 ? "" : "s"} •
                          ${session.engine === "pcm-wav" ? "PCM WAV" : "MediaRecorder"} ${session.savedManifestToDirectory ? " • Saved to folder" : ""}
                        </span>
                      </div>
                      <div class="session-actions">
                        <button type="button" @click=${() => props.onDownloadManifest(session)}>Manifest JSON</button>
                        <button type="button" @click=${() => props.onDeleteSession(session.sessionId)}>Delete</button>
                      </div>
                    </header>

                    ${session.manifestWriteError ? html`<div class="write-error">Manifest save error: ${session.manifestWriteError}</div>` : nothing}

                    <ul class="stem-list">
                      ${repeat(
                        session.stems,
                        (stem) => stem.id,
                        (stem) => html`
                          <li class="stem-item">
                            <div class="stem-top">
                              <span class=${stem.sourceKind === "mic" ? "kind-tag is-mic" : "kind-tag is-display"}>
                                ${stem.sourceKind === "mic" ? "MIC" : "SYS/TAB"}
                              </span>
                              <span class="stem-name" title=${stem.fileName}>${stem.fileName}</span>
                              <div class="stem-actions">
                                <button type="button" @click=${() => props.onDownloadStem(stem)}>Download</button>
                                <button type="button" @click=${() => props.onDeleteStem(session.sessionId, stem.id)}>×</button>
                              </div>
                            </div>

                            <div class="stem-meta">
                              <span>${formatDuration(stem.durationMs)}</span>
                              <span>${formatBytes(stem.sizeBytes)}</span>
                              <span>${stem.mimeType}</span>
                              ${stem.sampleRate ? html`<span>${stem.sampleRate} Hz</span>` : nothing}
                              ${stem.channelCount ? html`<span>${stem.channelCount}ch</span>` : nothing}
                              ${stem.bitDepth ? html`<span>${stem.bitDepth}-bit</span>` : nothing}
                              <span>${stem.recordProcessed ? `gain ${Math.round(stem.gainAtStart * 100)}%` : "raw"}</span>
                              ${stem.savedToDirectory ? html`<span class="saved-tag">✓ folder</span>` : nothing}
                            </div>

                            ${stem.directoryWriteError ? html`<div class="write-error">Folder save error: ${stem.directoryWriteError}</div>` : nothing}
                            ${StemAudioPlayer({ src: stem.objectUrl, sinkId$: props.globalSinkId$ })}
                          </li>
                        `,
                      )}
                    </ul>
                  </article>
                `,
              )}
            </div>
          `,
    ),
  );

  return html`
    <section class="recordings-tray">
      <header class="tray-header">
        <h2>Recordings (${observe(totalStems$)} stems)</h2>
        <button type="button" ?disabled=${observe(isEmpty$)} @click=${props.onClearAll}>Clear All</button>
      </header>
      <div class="tray-body">${observe(sessionsView$)}</div>
    </section>
  `;
});
