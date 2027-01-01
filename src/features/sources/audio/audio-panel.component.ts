import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, map, Observable } from "rxjs";
import type { AudioRecordEngine, DeviceOption, EchoCancellationMode, MicDspSettings } from "../../../shared/media-types";
import { select } from "../../../shared/rx";
import { FieldRow } from "../../../shared/ui/field-row.component";
import { FormSection } from "../../../shared/ui/form-section.component";
import { SourcePanel } from "../../../shared/ui/source-panel.component";
import { TechnicalDetails } from "../../../shared/ui/technical-details.component";
import { component, observe, withEffect } from "../../../ui-kit";
import type { AudioSourceHandle } from "../types";
import { DEFAULT_MIC_DSP, RAW_LOOPBACK_MIC_DSP } from "./audio-constraints";
import type { AudioEngine } from "./audio-engine";
import { drawRealtimeRta, RTA_BANDS, RTA_FLOOR_DB } from "./audio-rta";
import { computeRtaBandLevels, dbToNormalized, updateRtaPeaks } from "./wav-encoder";
import "./audio-panel.component.css";

const AUDIO_BITRATE_OPTIONS = [
  { label: "128 kbps", value: 128_000 },
  { label: "192 kbps", value: 192_000 },
  { label: "256 kbps", value: 256_000 },
  { label: "320 kbps", value: 320_000 },
] as const;

export interface AudioPanelProps {
  readonly source: AudioSourceHandle;
  readonly audioEngine: AudioEngine;
  readonly audioMimeTypes: readonly string[];
  readonly mics$: Observable<readonly DeviceOption[]>;
  readonly speakers$: Observable<readonly DeviceOption[]>;
  readonly setSinkIdSupported: boolean;
  readonly onRecaptureSystemAudio: () => void;
}

export const AudioPanel = component((props: AudioPanelProps) => {
  const { source } = props;
  const meterCanvasRef = createRef<HTMLCanvasElement>();

  const gainLabel$ = select(source.state$, (s) => `${Math.round(s.gain * 100)}%`);

  const meterReadout$ = select(
    source.meter$,
    (m) => ({ rmsStr: m.rmsDb <= -95 ? "-∞" : m.rmsDb.toFixed(1), peakStr: m.peakDb <= -95 ? "-∞" : m.peakDb.toFixed(1), clips: m.clipCount }),
    (a, b) => a.rmsStr === b.rmsStr && a.peakStr === b.peakStr && a.clips === b.clips,
  ).pipe(
    map(
      ({ rmsStr, peakStr, clips }) => html`
        <span>Level ${rmsStr} dB · Peak ${peakStr} dB${clips > 0 ? html` · <strong class="clip-alert">${clips} clip</strong>` : nothing}</span>
        ${clips > 0 ? html`<button type="button" @click=${() => source.resetClips()}>Reset</button>` : nothing}
      `,
    ),
  );

  const prefsBar$ = select(
    source.state$,
    (s) => ({ kind: s.kind, custom: s.hasCustomPrefs }),
    (a, b) => a.kind === b.kind && a.custom === b.custom,
  ).pipe(
    map(({ kind, custom }) => {
      if (!custom) return nothing;
      if (kind === "mic") {
        return html`
          <div class="section-actions">
            <button
              type="button"
              title="Promote this microphone's format, gain, monitor output, and DSP settings to default for all microphones"
              @click=${() => source.saveAsTypeDefault()}
            >
              Save as default
            </button>
            <button
              type="button"
              title="Clear saved per-device overrides and reset this microphone back to Microphone defaults"
              @click=${() => void source.resetToDefaults()}
            >
              Reset
            </button>
          </div>
        `;
      }
      return html`<button type="button" title="Reset System Audio preferences back to built-in smart defaults" @click=${() => void source.resetToDefaults()}>
        Reset defaults
      </button>`;
    }),
  );

  const micDeviceOptions$ = combineLatest([props.mics$, select(source.state$, (s) => s.deviceId)]).pipe(
    map(
      ([mics, currentId]) => html`
        ${mics.length === 0 ? html`<option value=${currentId}>Current microphone</option>` : nothing}
        ${mics.map((m) => html`<option value=${m.deviceId} ?selected=${m.deviceId === currentId}>${m.label}</option>`)}
      `,
    ),
  );

  const speakerOptions$ = combineLatest([props.speakers$, select(source.state$, (s) => s.monitorSinkId)]).pipe(
    map(
      ([speakers, currentSink]) => html`
        <option value="" ?selected=${currentSink === ""}>Default output</option>
        ${speakers.map((sp) => html`<option value=${sp.deviceId} ?selected=${sp.deviceId === currentSink}>${sp.label}</option>`)}
      `,
    ),
  );

  const compressedOptions$ = select(
    source.state$,
    (s) => ({ isCompressed: s.audioEngine === "media-recorder", mime: s.audioMimeType, bps: s.audioBitsPerSecond }),
    (a, b) => a.isCompressed === b.isCompressed && a.mime === b.mime && a.bps === b.bps,
  ).pipe(
    map(({ isCompressed, mime, bps }) =>
      !isCompressed
        ? nothing
        : FieldRow({
            label: "Codec & Rate",
            control: html`
              <select
                aria-label="Audio codec"
                .value=${mime}
                @change=${(e: Event) => source.updateRecording({ audioMimeType: (e.target as HTMLSelectElement).value })}
              >
                ${props.audioMimeTypes.length === 0 ? html`<option value="">Browser default</option>` : props.audioMimeTypes.map((m) => html`<option value=${m}>${m}</option>`)}
              </select>
              <select
                aria-label="Audio bitrate"
                .value=${String(bps)}
                @change=${(e: Event) => source.updateRecording({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
              >
                ${AUDIO_BITRATE_OPTIONS.map((o) => html`<option value=${String(o.value)}>${o.label}</option>`)}
              </select>
            `,
          }),
    ),
  );

  const updateDsp = (patch: Partial<MicDspSettings>) => void source.applyDsp({ ...source.state$.value.dsp, ...patch });

  const micDspView$ = select(
    source.state$,
    (s) => ({ kind: s.kind, dsp: s.dsp }),
    (a, b) => a.kind === b.kind && a.dsp === b.dsp,
  ).pipe(
    map(({ kind, dsp }) => {
      if (kind !== "mic") return nothing;
      return FormSection({
        title: "Processing",
        action: html`
          <div class="section-actions">
            <button
              type="button"
              title="Enable voice echo cancellation, noise suppression, and auto gain"
              @click=${() => void source.applyDsp(DEFAULT_MIC_DSP)}
            >
              Voice
            </button>
            <button
              type="button"
              title="Disable voice processing and capture 48 kHz stereo — ideal for music or loopback audio"
              @click=${() => void source.applyDsp(RAW_LOOPBACK_MIC_DSP)}
            >
              Raw Stereo
            </button>
          </div>
        `,
        content: html`
          ${FieldRow({
            label: "Echo cancel",
            control: html`
              <select
                .value=${dsp.echoCancellation}
                @change=${(e: Event) => updateDsp({ echoCancellation: (e.target as HTMLSelectElement).value as EchoCancellationMode })}
              >
                <option value="false">Off</option>
                <option value="true">Standard</option>
                <option value="remote-only">Remote only</option>
                <option value="all">All system audio</option>
              </select>
            `,
          })}
          ${FieldRow({
            label: "Filters",
            control: html`
              <label class="check-label"
                ><input
                  type="checkbox"
                  .checked=${dsp.noiseSuppression}
                  @change=${(e: Event) => updateDsp({ noiseSuppression: (e.target as HTMLInputElement).checked })}
                />
                Noise suppression</label
              >
              <label class="check-label"
                ><input
                  type="checkbox"
                  .checked=${dsp.autoGainControl}
                  @change=${(e: Event) => updateDsp({ autoGainControl: (e.target as HTMLInputElement).checked })}
                />
                Auto gain</label
              >
              <label class="check-label"
                ><input
                  type="checkbox"
                  .checked=${dsp.voiceIsolation}
                  @change=${(e: Event) => updateDsp({ voiceIsolation: (e.target as HTMLInputElement).checked })}
                />
                Voice isolation</label
              >
            `,
          })}
          ${FieldRow({
            label: "Capture",
            control: html`
              <select
                aria-label="Channel count"
                .value=${String(dsp.channelCount)}
                @change=${(e: Event) => {
                  const v = (e.target as HTMLSelectElement).value;
                  updateDsp({ channelCount: v === "auto" ? "auto" : Number(v) });
                }}
              >
                <option value="auto">Auto channels</option>
                <option value="1">Mono</option>
                <option value="2">Stereo</option>
              </select>
              <select
                aria-label="Sample rate"
                .value=${String(dsp.sampleRate)}
                @change=${(e: Event) => {
                  const v = (e.target as HTMLSelectElement).value;
                  updateDsp({ sampleRate: v === "auto" ? "auto" : Number(v) });
                }}
              >
                <option value="auto">Auto rate</option>
                <option value="44100">44.1 kHz</option>
                <option value="48000">48 kHz</option>
              </select>
            `,
          })}
        `,
      });
    }),
  );

  const meterEffect$ = new Observable<void>(() => {
    let rafId = 0;
    let fftBuffer: Float32Array | null = null;
    const bandLevels = new Float32Array(RTA_BANDS.length);
    const bandPeaks = new Float32Array(RTA_BANDS.length);
    let livePeakHold = 0;

    let observedCanvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let cssW = 0;
    let cssH = 0;

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (rect) {
              cssW = rect.width;
              cssH = rect.height;
            }
          })
        : null;

    const tick = () => {
      const canvas = meterCanvasRef.value;
      const branch = props.audioEngine.getBranch(source.id);
      if (canvas && branch) {
        if (canvas !== observedCanvas) {
          if (observedCanvas) resizeObserver?.unobserve(observedCanvas);
          observedCanvas = canvas;
          ctx = canvas.getContext("2d");
          cssW = canvas.clientWidth;
          cssH = canvas.clientHeight;
          resizeObserver?.observe(canvas);
        } else if (!resizeObserver) {
          cssW = canvas.clientWidth;
          cssH = canvas.clientHeight;
        }

        const w = Math.floor(cssW);
        const h = Math.floor(cssH);
        if (ctx && w > 0 && h > 0) {
          const dpr = window.devicePixelRatio || 1;
          const bw = Math.round(w * dpr);
          const bh = Math.round(h * dpr);
          if (canvas.width !== bw || canvas.height !== bh) {
            canvas.width = bw;
            canvas.height = bh;
          }
          if (!fftBuffer || fftBuffer.length !== branch.frequencyBinCount) fftBuffer = new Float32Array(branch.frequencyBinCount);
          branch.getFrequencyDb(fftBuffer);
          computeRtaBandLevels(fftBuffer, branch.sampleRate, RTA_BANDS, RTA_FLOOR_DB, 0, bandLevels);
          updateRtaPeaks(bandLevels, bandPeaks, 0.008);

          const reading = branch.sampleMeter();
          livePeakHold = Math.max(dbToNormalized(reading.peakDb, RTA_FLOOR_DB), livePeakHold * 0.975);
          drawRealtimeRta(ctx, w, h, dpr, bandLevels, bandPeaks, reading.rmsDb, reading.peakDb, livePeakHold, reading.clipped);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
    };
  });

  const technicalData$ = select(
    source.state$,
    (s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities }),
    (a, b) => a.settings === b.settings && a.capabilities === b.capabilities,
  );

  const template = SourcePanel({
    className: "audio-panel",
    preview: html`
      <div class="meter-stage">
        <div class="meter-head mono muted">${observe(meterReadout$)}</div>
        <canvas ${ref(meterCanvasRef)}></canvas>
      </div>
    `,
    controls: html`
      ${FormSection({
        title: source.kind === "mic" ? "Microphone" : "System Audio",
        action: html`${observe(prefsBar$)}`,
        content: html`
          ${FieldRow({
            label: "Name",
            control: html`<input
              type="text"
              .value=${observe(select(source.state$, (s) => s.label))}
              @input=${(e: Event) => source.rename((e.target as HTMLInputElement).value)}
            />`,
          })}
          ${FieldRow({
            label: source.kind === "mic" ? "Device" : "Source",
            control:
              source.kind === "mic"
                ? html`<select @change=${(e: Event) => void source.switchMicDevice((e.target as HTMLSelectElement).value)}>
                    ${observe(micDeviceOptions$)}
                  </select>`
                : html`<button type="button" @click=${props.onRecaptureSystemAudio}>Change Audio Source</button>`,
          })}
        `,
      })}
      ${FormSection({
        title: "Level & Monitor",
        content: html`
          ${FieldRow({
            label: "Gain",
            slider: true,
            control: html`
              <input
                type="range"
                min="0"
                max="3"
                step="0.05"
                .value=${observe(select(source.state$, (s) => String(s.gain)))}
                @input=${(e: Event) => source.setGain(Number((e.target as HTMLInputElement).value))}
              />
              <span class="mono slider-val">${observe(gainLabel$)}</span>
            `,
          })}
          ${FieldRow({
            label: "Options",
            control: html`
              <button type="button" @click=${() => source.setGain(1)}>Reset 100%</button>
              <label class="check-label"
                ><input
                  type="checkbox"
                  .checked=${observe(select(source.state$, (s) => s.muted))}
                  @change=${(e: Event) => source.setMuted((e.target as HTMLInputElement).checked)}
                />
                Mute</label
              >
              <label class="check-label" title="When off, the unmodified hardware signal is recorded; enable to apply software gain and mute to the file">
                <input
                  type="checkbox"
                  .checked=${observe(select(source.state$, (s) => s.recordProcessedGain))}
                  @change=${(e: Event) => source.setRecordProcessed((e.target as HTMLInputElement).checked)}
                />
                Apply gain to recording
              </label>
            `,
          })}
          ${FieldRow({
            label: "Monitor",
            control: html`
              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${observe(select(source.state$, (s) => s.monitorEnabled))}
                  @change=${(e: Event) => source.setMonitor((e.target as HTMLInputElement).checked, source.state$.value.monitorSinkId)}
                />
                Listen live
              </label>
              ${
                props.setSinkIdSupported
                  ? html`<select
                      aria-label="Monitor output device"
                      @change=${(e: Event) => source.setMonitor(source.state$.value.monitorEnabled, (e.target as HTMLSelectElement).value)}
                    >
                      ${observe(speakerOptions$)}
                    </select>`
                  : nothing
              }
            `,
          })}
        `,
      })}
      ${FormSection({
        title: "Recording",
        content: html`
          ${FieldRow({
            label: "Format",
            control: html`
              <select
                .value=${observe(select(source.state$, (s) => s.audioEngine))}
                @change=${(e: Event) => source.updateRecording({ audioEngine: (e.target as HTMLSelectElement).value as AudioRecordEngine })}
              >
                <option value="wav-16">Lossless WAV (16-bit)</option>
                <option value="wav-32f">Lossless WAV (32-bit float)</option>
                <option value="media-recorder">Compressed</option>
              </select>
            `,
          })}
          ${observe(compressedOptions$)}
        `,
      })}
      ${observe(micDspView$)} ${TechnicalDetails({ data$: technicalData$ })}
    `,
  });

  return withEffect(template, meterEffect$);
});
