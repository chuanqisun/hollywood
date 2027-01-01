import { html, nothing, type TemplateResult } from "lit-html";
import type { Observable } from "rxjs";
import type { TransformRecordMode } from "../../../shared/media-types";
import { select } from "../../../shared/rx";
import { FieldRow } from "../../../shared/ui/field-row.component";
import { FormSection } from "../../../shared/ui/form-section.component";
import { component, observe } from "../../../ui-kit";

export const VIDEO_BITRATE_OPTIONS = [
  { label: "4 Mbps", value: 4_000_000 },
  { label: "8 Mbps", value: 8_000_000 },
  { label: "12 Mbps", value: 12_000_000 },
  { label: "20 Mbps", value: 20_000_000 },
  { label: "35 Mbps", value: 35_000_000 },
] as const;

export interface VideoRecordingStateSlice {
  readonly videoMimeType: string;
  readonly videoBitsPerSecond: number;
  readonly transformMode: TransformRecordMode;
  readonly pausePreviewOnRec: boolean;
}

export interface VideoRecordingFieldsProps {
  readonly state$: Observable<VideoRecordingStateSlice>;
  readonly videoMimeTypes: readonly string[];
  readonly extraRow?: () => TemplateResult | typeof nothing;
  readonly onUpdate: (patch: Partial<VideoRecordingStateSlice>) => void;
}

export const VideoRecordingFields = component((props: VideoRecordingFieldsProps) =>
  FormSection({
    title: "Recording",
    content: html`
      ${FieldRow({
        label: "Codec & Rate",
        control: html`
          <select
            aria-label="Video codec"
            .value=${observe(select(props.state$, (s) => s.videoMimeType))}
            @change=${(e: Event) => props.onUpdate({ videoMimeType: (e.target as HTMLSelectElement).value })}
          >
            ${props.videoMimeTypes.length === 0 ? html`<option value="">Browser default</option>` : props.videoMimeTypes.map((mime) => html`<option value=${mime}>${mime}</option>`)}
          </select>
          <select
            aria-label="Video bitrate"
            .value=${observe(select(props.state$, (s) => String(s.videoBitsPerSecond)))}
            @change=${(e: Event) => props.onUpdate({ videoBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
          >
            ${VIDEO_BITRATE_OPTIONS.map((opt) => html`<option value=${String(opt.value)}>${opt.label}</option>`)}
          </select>
        `,
      })}
      ${props.extraRow ? props.extraRow() : nothing}
      ${FieldRow({
        label: "Transform",
        control: html`
          <select
            aria-label="Transform handling"
            title="How preview flip/rotate is recorded: Save in metadata records the raw stream at zero extra overhead and stores transform info in session metadata; Bake into video permanently renders flip/rotate into the video pixels"
            .value=${observe(select(props.state$, (s) => s.transformMode))}
            @change=${(e: Event) => props.onUpdate({ transformMode: (e.target as HTMLSelectElement).value as TransformRecordMode })}
          >
            <option value="raw">Save in metadata</option>
            <option value="baked">Bake into video</option>
          </select>
          <label class="check-label" title="Pause preview playback during recording to minimize CPU/GPU overhead">
            <input
              type="checkbox"
              .checked=${observe(select(props.state$, (s) => s.pausePreviewOnRec))}
              @change=${(e: Event) => props.onUpdate({ pausePreviewOnRec: (e.target as HTMLInputElement).checked })}
            />
            Pause preview while recording
          </label>
        `,
      })}
    `,
  }),
);
