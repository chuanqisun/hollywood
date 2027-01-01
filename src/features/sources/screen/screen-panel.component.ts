import { html, nothing } from "lit-html";
import { combineLatest, map, type Observable } from "rxjs";
import type { PhotoFormat, VideoContentHint } from "../../../shared/media-types";
import { select } from "../../../shared/rx";
import { FieldRow } from "../../../shared/ui/field-row.component";
import { FormSection } from "../../../shared/ui/form-section.component";
import { SourcePanel } from "../../../shared/ui/source-panel.component";
import { TechnicalDetails } from "../../../shared/ui/technical-details.component";
import { component, observe } from "../../../ui-kit";
import { VideoPreview } from "../shared/video-preview.component";
import { VideoRecordingFields } from "../shared/video-recording-fields.component";
import type { ScreenSourceHandle } from "../types";

export interface ScreenPanelProps {
  readonly source: ScreenSourceHandle;
  readonly videoMimeTypes: readonly string[];
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly onRecapture: () => void;
  readonly onSnapFrame: (videoEl: HTMLVideoElement | null) => void;
}

export const ScreenPanel = component((props: ScreenPanelProps) => {
  const { source } = props;
  let liveVideoEl: HTMLVideoElement | null = null;

  const previewPaused$ = select(
    combineLatest([props.isRecordingOrPaused$, select(source.state$, (s) => s.pausePreviewOnRec)]),
    ([rec, pauseOnRec]) => rec && pauseOnRec,
  );
  const transform$ = select(source.state$, (s) => s.transform);
  const dimensions$ = select(
    source.state$,
    (s) => ({ width: s.width, height: s.height }),
    (a, b) => a.width === b.width && a.height === b.height,
  );

  const zoomControls$ = select(
    source.state$,
    (s) => ({ canControlZoom: s.canControlZoom, zoomLevel: s.zoomLevel }),
    (a, b) => a.canControlZoom === b.canControlZoom && a.zoomLevel === b.zoomLevel,
  ).pipe(
    map(({ canControlZoom, zoomLevel }) =>
      canControlZoom
        ? FieldRow({
            label: "Tab Zoom",
            control: html`
              <button type="button" @click=${() => void source.zoom("out")}>-</button>
              <span class="mono muted">${zoomLevel !== null ? `${zoomLevel}%` : "—"}</span>
              <button type="button" @click=${() => void source.zoom("in")}>+</button>
              <button type="button" @click=${() => void source.zoom("reset")}>Reset</button>
            `,
          })
        : nothing,
    ),
  );

  const resetAction$ = select(source.state$, (s) => s.hasCustomPrefs).pipe(
    map((custom) =>
      custom
        ? html`<button type="button" title="Reset Screen preferences back to built-in smart defaults" @click=${() => source.resetToDefaults()}>
            Reset defaults
          </button>`
        : nothing,
    ),
  );

  const technicalData$ = select(
    source.state$,
    (s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities }),
    (a, b) => a.settings === b.settings && a.capabilities === b.capabilities,
  );

  return SourcePanel({
    preview: VideoPreview({
      stream$: source.stream$,
      transform$,
      dimensions$,
      paused$: previewPaused$,
      onSetTransform: (next) => source.setTransform(next),
      onVideoElement: (el) => {
        liveVideoEl = el;
      },
    }),
    controls: html`
      ${FormSection({
        title: "Screen",
        action: html`${observe(resetAction$)}`,
        content: html`
          ${FieldRow({
            label: "Name",
            control: html`
              <input
                type="text"
                .value=${observe(select(source.state$, (s) => s.label))}
                @input=${(e: Event) => source.rename((e.target as HTMLInputElement).value)}
              />
              <button type="button" @click=${props.onRecapture}>Change Screen</button>
            `,
          })}
          ${observe(zoomControls$)}
        `,
      })}
      ${VideoRecordingFields({
        state$: source.state$,
        videoMimeTypes: props.videoMimeTypes,
        onUpdate: (patch) => source.updateRecording(patch),
        extraRow: () =>
          FieldRow({
            label: "Optimization",
            control: html`
              <select
                aria-label="Content hint"
                title="Hints to the video encoder whether to prioritize crisp text and fine detail or smoother motion"
                .value=${observe(select(source.state$, (s) => s.contentHint))}
                @change=${(e: Event) => source.setContentHint((e.target as HTMLSelectElement).value as VideoContentHint)}
              >
                <option value="">Auto</option>
                <option value="text">Text &amp; code</option>
                <option value="detail">Fine detail</option>
                <option value="motion">Smooth motion</option>
              </select>
            `,
          }),
      })}
      ${FormSection({
        title: "Snapshot",
        action: html`<button type="button" @click=${() => props.onSnapFrame(liveVideoEl)}>Snap Frame</button>`,
        content: FieldRow({
          label: "Format",
          control: html`
            <select
              aria-label="Snapshot image format"
              .value=${observe(select(source.state$, (s) => s.photoFormat))}
              @change=${(e: Event) => source.updateRecording({ photoFormat: (e.target as HTMLSelectElement).value as PhotoFormat })}
            >
              <option value="image/png">PNG (Lossless)</option>
              <option value="image/webp">WebP</option>
              <option value="image/jpeg">JPEG</option>
            </select>
          `,
        }),
      })}
      ${TechnicalDetails({ data$: technicalData$ })}
    `,
  });
});
