import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import { DEFAULT_MIC_DSP, RAW_LOOPBACK_MIC_DSP } from "../core/audio-constraints";
import type { AudioRecordEngine, AudioSourceState, DeviceOption, EchoCancellationMode, MicDspSettings, SourceEntry } from "../core/types";
import { buildLogRtaBands, classifyAudioLevelZone, computeRtaBandLevels, dbToNormalized, updateRtaPeaks } from "../core/wav-encoder";
import type { AudioEngine } from "../media/audio-engine";
import { component, observe, withEffect } from "../ui-kit";
import "./audio-panel.component.css";

const AUDIO_BITRATE_OPTIONS = [
  { label: "128 kbps", value: 128_000 },
  { label: "192 kbps", value: 192_000 },
  { label: "256 kbps", value: 256_000 },
  { label: "320 kbps", value: 320_000 },
] as const;

const RTA_MIN_HZ = 30;
const RTA_MAX_HZ = 20_000;
const RTA_FLOOR_DB = -80;
const RTA_BANDS = buildLogRtaBands(36, RTA_MIN_HZ, RTA_MAX_HZ);
const RTA_DB_MARKS = [0, -20, -40, -60, -80] as const;
const RTA_FREQ_MARKS = [
  { hz: 63, label: "63" },
  { hz: 125, label: "125" },
  { hz: 250, label: "250" },
  { hz: 500, label: "500" },
  { hz: 1000, label: "1k" },
  { hz: 2000, label: "2k" },
  { hz: 4000, label: "4k" },
  { hz: 8000, label: "8k" },
  { hz: 16000, label: "16k" },
] as const;

export interface AudioPanelProps {
  readonly entry: SourceEntry;
  readonly audioEngine: AudioEngine;
  readonly audioMimeTypes: readonly string[];
  readonly mics$: Observable<readonly DeviceOption[]>;
  readonly speakers$: Observable<readonly DeviceOption[]>;
  readonly setSinkIdSupported: boolean;
  readonly onRename: (label: string) => void;
  readonly onSwitchMicDevice: (deviceId: string) => void;
  readonly onRecaptureSystemAudio: () => void;
  readonly onUpdateRecordingSettings: (patch: Partial<Pick<AudioSourceState, "audioEngine" | "audioMimeType" | "audioBitsPerSecond">>) => void;
  readonly onSetGain: (gain: number) => void;
  readonly onSetMuted: (muted: boolean) => void;
  readonly onSetRecordProcessed: (processed: boolean) => void;
  readonly onSetMonitor: (enabled: boolean, sinkId: string) => void;
  readonly onApplyDsp: (dsp: MicDspSettings) => void;
  readonly onResetClips: () => void;
}

export const AudioPanel = component((props: AudioPanelProps) => {
  const meterCanvasRef = createRef<HTMLCanvasElement>();
  const state$ = props.entry.state$ as Observable<AudioSourceState>;

  const gainLabel$ = state$.pipe(
    map((s) => `${Math.round(s.gain * 100)}%`),
    distinctUntilChanged(),
  );

  const meterReadout$ = state$.pipe(
    map((s) => ({
      rmsStr: s.rmsDb <= -95 ? "-∞" : s.rmsDb.toFixed(1),
      peakStr: s.peakDb <= -95 ? "-∞" : s.peakDb.toFixed(1),
      clips: s.clipCount,
    })),
    distinctUntilChanged((a, b) => a.rmsStr === b.rmsStr && a.peakStr === b.peakStr && a.clips === b.clips),
    map(
      ({ rmsStr, peakStr, clips }) => html`
        <span>Level ${rmsStr} dB · Peak ${peakStr} dB${clips > 0 ? html` · <strong class="clip-alert">${clips} clip</strong>` : nothing}</span>
        ${clips > 0 ? html`<button type="button" @click=${props.onResetClips}>Reset</button>` : nothing}
      `,
    ),
  );

  const micDeviceOptions$ = combineLatest([
    props.mics$,
    state$.pipe(
      map((s) => s.deviceId),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(
      ([mics, currentId]) => html`
        ${mics.length === 0 ? html`<option value=${currentId}>Current microphone</option>` : nothing}
        ${mics.map((m) => html`<option value=${m.deviceId} ?selected=${m.deviceId === currentId}>${m.label}</option>`)}
      `,
    ),
  );

  const speakerOptions$ = combineLatest([
    props.speakers$,
    state$.pipe(
      map((s) => s.monitorSinkId),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(
      ([speakers, currentSink]) => html`
        <option value="" ?selected=${currentSink === ""}>Default output</option>
        ${speakers.map((sp) => html`<option value=${sp.deviceId} ?selected=${currentSink === sp.deviceId}>${sp.label}</option>`)}
      `,
    ),
  );

  const compressedOptions$ = state$.pipe(
    map((s) => ({ isCompressed: s.audioEngine === "media-recorder", mime: s.audioMimeType, bps: s.audioBitsPerSecond })),
    distinctUntilChanged((a, b) => a.isCompressed === b.isCompressed && a.mime === b.mime && a.bps === b.bps),
    map(({ isCompressed, mime, bps }) =>
      !isCompressed
        ? nothing
        : html`
            <div class="field-row">
              <span class="field-label">Codec &amp; Rate</span>
              <div class="field-control">
                <select
                  aria-label="Audio codec"
                  .value=${mime}
                  @change=${(e: Event) => props.onUpdateRecordingSettings({ audioMimeType: (e.target as HTMLSelectElement).value })}
                >
                  ${
                    props.audioMimeTypes.length === 0
                      ? html`<option value="">Browser default</option>`
                      : props.audioMimeTypes.map((m) => html`<option value=${m}>${m}</option>`)
                  }
                </select>
                <select
                  aria-label="Audio bitrate"
                  .value=${String(bps)}
                  @change=${(e: Event) => props.onUpdateRecordingSettings({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
                >
                  ${AUDIO_BITRATE_OPTIONS.map((o) => html`<option value=${String(o.value)}>${o.label}</option>`)}
                </select>
              </div>
            </div>
          `,
    ),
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
      const branch = props.audioEngine.getBranch(props.entry.id);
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
          const backingW = Math.round(w * dpr);
          const backingH = Math.round(h * dpr);
          if (canvas.width !== backingW || canvas.height !== backingH) {
            canvas.width = backingW;
            canvas.height = backingH;
          }

          if (!fftBuffer || fftBuffer.length !== branch.frequencyBinCount) {
            fftBuffer = new Float32Array(branch.frequencyBinCount);
          }
          branch.getFrequencyDb(fftBuffer);
          computeRtaBandLevels(fftBuffer, branch.sampleRate, RTA_BANDS, RTA_FLOOR_DB, 0, bandLevels);
          updateRtaPeaks(bandLevels, bandPeaks, 0.008);

          const reading = branch.sampleMeter();
          const liveNormPeak = dbToNormalized(reading.peakDb, RTA_FLOOR_DB);
          livePeakHold = Math.max(liveNormPeak, livePeakHold * 0.975);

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

  const updateDsp = (patch: Partial<MicDspSettings>) => {
    const cur = props.entry.state$.value as AudioSourceState;
    props.onApplyDsp({ ...cur.dsp, ...patch });
  };

  const micDspView$ = state$.pipe(
    map((s) => ({ kind: s.kind, dsp: s.dsp })),
    distinctUntilChanged((a, b) => a.kind === b.kind && a.dsp === b.dsp),
    map(({ kind, dsp }) => {
      if (kind !== "mic") return nothing;

      return html`
        <div class="form-group">
          <div class="group-head">
            <span>Processing</span>
            <div class="preset-bar">
              <button type="button" title="Enable voice echo cancellation, noise suppression, and auto gain" @click=${() => props.onApplyDsp(DEFAULT_MIC_DSP)}>
                Voice
              </button>
              <button
                type="button"
                title="Disable voice processing and capture 48 kHz stereo — ideal for music or loopback audio"
                @click=${() => props.onApplyDsp(RAW_LOOPBACK_MIC_DSP)}
              >
                Raw Stereo
              </button>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Echo cancel</span>
            <div class="field-control">
              <select
                .value=${dsp.echoCancellation}
                @change=${(e: Event) => updateDsp({ echoCancellation: (e.target as HTMLSelectElement).value as EchoCancellationMode })}
              >
                <option value="false">Off</option>
                <option value="true">Standard</option>
                <option value="remote-only">Remote only</option>
                <option value="all">All system audio</option>
              </select>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Filters</span>
            <div class="field-control">
              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${dsp.noiseSuppression}
                  @change=${(e: Event) => updateDsp({ noiseSuppression: (e.target as HTMLInputElement).checked })}
                />
                Noise suppression
              </label>

              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${dsp.autoGainControl}
                  @change=${(e: Event) => updateDsp({ autoGainControl: (e.target as HTMLInputElement).checked })}
                />
                Auto gain
              </label>

              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${dsp.voiceIsolation}
                  @change=${(e: Event) => updateDsp({ voiceIsolation: (e.target as HTMLInputElement).checked })}
                />
                Voice isolation
              </label>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Capture</span>
            <div class="field-control">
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
            </div>
          </div>
        </div>
      `;
    }),
  );

  const template = html`
    <div class="source-panel audio-panel">
      <div class="panel-preview-col">
        <div class="meter-stage">
          <div class="meter-head mono muted">${observe(meterReadout$)}</div>
          <canvas ${ref(meterCanvasRef)}></canvas>
        </div>
      </div>

      <div class="panel-controls-col">
        <div class="form-group">
          <div class="field-row">
            <span class="field-label">Name</span>
            <div class="field-control">
              <input
                type="text"
                .value=${observe(
                  state$.pipe(
                    map((s) => s.label),
                    distinctUntilChanged(),
                  ),
                )}
                @input=${(e: Event) => props.onRename((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">${props.entry.kind === "mic" ? "Device" : "Source"}</span>
            <div class="field-control">
              ${
                props.entry.kind === "mic"
                  ? html`
                      <select @change=${(e: Event) => props.onSwitchMicDevice((e.target as HTMLSelectElement).value)}>
                        ${observe(micDeviceOptions$)}
                      </select>
                    `
                  : html`<button type="button" @click=${props.onRecaptureSystemAudio}>Change Audio Source</button>`
              }
            </div>
          </div>
        </div>

        <div class="form-group">
          <div class="group-head">
            <span>Level &amp; Monitor</span>
          </div>

          <div class="field-row">
            <span class="field-label">Gain</span>
            <div class="field-control is-slider">
              <input
                type="range"
                min="0"
                max="3"
                step="0.05"
                .value=${observe(
                  state$.pipe(
                    map((s) => String(s.gain)),
                    distinctUntilChanged(),
                  ),
                )}
                @input=${(e: Event) => props.onSetGain(Number((e.target as HTMLInputElement).value))}
              />
              <span class="mono slider-val">${observe(gainLabel$)}</span>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Options</span>
            <div class="field-control">
              <button type="button" @click=${() => props.onSetGain(1)}>Reset 100%</button>

              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${observe(
                    state$.pipe(
                      map((s) => s.muted),
                      distinctUntilChanged(),
                    ),
                  )}
                  @change=${(e: Event) => props.onSetMuted((e.target as HTMLInputElement).checked)}
                />
                Mute
              </label>

              <label class="check-label" title="When off, the unmodified hardware signal is recorded; enable to apply software gain and mute to the file">
                <input
                  type="checkbox"
                  .checked=${observe(
                    state$.pipe(
                      map((s) => s.recordProcessedGain),
                      distinctUntilChanged(),
                    ),
                  )}
                  @change=${(e: Event) => props.onSetRecordProcessed((e.target as HTMLInputElement).checked)}
                />
                Apply gain to recording
              </label>
            </div>
          </div>

          <div class="field-row">
            <span class="field-label">Monitor</span>
            <div class="field-control">
              <label class="check-label">
                <input
                  type="checkbox"
                  .checked=${observe(
                    state$.pipe(
                      map((s) => s.monitorEnabled),
                      distinctUntilChanged(),
                    ),
                  )}
                  @change=${(e: Event) => {
                    const cur = props.entry.state$.value as AudioSourceState;
                    props.onSetMonitor((e.target as HTMLInputElement).checked, cur.monitorSinkId);
                  }}
                />
                Listen live
              </label>

              ${
                props.setSinkIdSupported
                  ? html`
                      <select
                        aria-label="Monitor output device"
                        @change=${(e: Event) => {
                          const cur = props.entry.state$.value as AudioSourceState;
                          props.onSetMonitor(cur.monitorEnabled, (e.target as HTMLSelectElement).value);
                        }}
                      >
                        ${observe(speakerOptions$)}
                      </select>
                    `
                  : nothing
              }
            </div>
          </div>
        </div>

        <div class="form-group">
          <div class="group-head">
            <span>Recording</span>
          </div>

          <div class="field-row">
            <span class="field-label">Format</span>
            <div class="field-control">
              <select
                .value=${observe(
                  state$.pipe(
                    map((s) => s.audioEngine),
                    distinctUntilChanged(),
                  ),
                )}
                @change=${(e: Event) => props.onUpdateRecordingSettings({ audioEngine: (e.target as HTMLSelectElement).value as AudioRecordEngine })}
              >
                <option value="wav-16">Lossless WAV (16-bit)</option>
                <option value="wav-32f">Lossless WAV (32-bit float)</option>
                <option value="media-recorder">Compressed</option>
              </select>
            </div>
          </div>

          ${observe(compressedOptions$)}
        </div>

        ${observe(micDspView$)}

        <details class="sub-details">
          <summary>Technical Details</summary>
          <pre class="mono raw-json">
${observe(
  state$.pipe(
    map((s) => ({ settings: s.rawSettings, capabilities: s.rawCapabilities })),
    distinctUntilChanged((a, b) => a.settings === b.settings && a.capabilities === b.capabilities),
    map((obj) => JSON.stringify(obj, null, 2)),
  ),
)}</pre>
        </details>
      </div>
    </div>
  `;

  return withEffect(template, meterEffect$);
});

function drawRealtimeRta(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
  bandLevels: Float32Array,
  bandPeaks: Float32Array,
  liveRmsDb: number,
  livePeakDb: number,
  livePeakHold: number,
  liveClipped: boolean,
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const axisW = 30;
  const liveW = 12;
  const liveGap = 10;
  const rightPad = 2;
  const topPad = 8;
  const botPad = 18;
  const plotH = Math.max(20, h - topPad - botPad);
  const plotX = axisW;
  const plotW = Math.max(40, w - axisW - liveW - liveGap - rightPad);
  const liveX = Math.round(plotX + plotW + liveGap);
  const logSpan = Math.log(RTA_MAX_HZ / RTA_MIN_HZ);

  const yForDb = (db: number): number => topPad + (1 - dbToNormalized(db, RTA_FLOOR_DB)) * plotH;
  const xForHz = (hz: number): number => plotX + (Math.log(hz / RTA_MIN_HZ) / logSpan) * plotW;

  // Horizontal dB reference guides + labels
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const db of RTA_DB_MARKS) {
    const y = Math.floor(yForDb(db)) + 0.5;
    ctx.strokeStyle = db === 0 ? "rgba(248, 113, 113, 0.3)" : db === -20 ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(w - rightPad, y);
    ctx.stroke();

    ctx.fillStyle = "rgba(228, 228, 231, 0.52)";
    ctx.fillText(db === 0 ? "0" : String(db), axisW - 6, y);
  }

  // Vertical log-frequency guides + bottom labels
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const mark of RTA_FREQ_MARKS) {
    const x = Math.floor(xForHz(mark.hz)) + 0.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, topPad);
    ctx.lineTo(x, topPad + plotH);
    ctx.stroke();

    ctx.fillStyle = "rgba(228, 228, 231, 0.52)";
    ctx.fillText(mark.label, x, topPad + plotH + 4);
  }

  // Realtime frequency bars + peak-hold caps (pixel-snapped for crisp edges)
  const count = bandLevels.length;
  const bottomY = Math.round(topPad + plotH);

  for (let i = 0; i < count; i += 1) {
    const level = bandLevels[i];
    const peak = bandPeaks[i];
    const x0 = Math.round(plotX + (i / count) * plotW);
    const x1 = Math.round(plotX + ((i + 1) / count) * plotW);
    const gap = x1 - x0 >= 6 ? 2 : 1;
    const x = x0 + Math.floor(gap / 2);
    const barW = Math.max(1, x1 - x0 - gap);

    if (level > 0.005) {
      const barH = Math.max(1, Math.round(level * plotH));
      const approxDb = RTA_FLOOR_DB + level * (0 - RTA_FLOOR_DB);
      ctx.fillStyle =
        approxDb >= -6
          ? "rgba(248, 113, 113, 0.8)"
          : approxDb >= -18
            ? "rgba(251, 191, 36, 0.72)"
            : approxDb >= -42
              ? "rgba(74, 222, 128, 0.64)"
              : "rgba(228, 228, 231, 0.36)";
      ctx.fillRect(x, bottomY - barH, barW, barH);
    }

    if (peak > 0.01) {
      const peakY = Math.round(bottomY - peak * plotH);
      const peakDb = RTA_FLOOR_DB + peak * (0 - RTA_FLOOR_DB);
      ctx.fillStyle = peakDb >= -6 ? "#f87171" : peakDb >= -18 ? "#fbbf24" : peakDb >= -42 ? "#4ade80" : "rgba(228, 228, 231, 0.78)";
      ctx.fillRect(x, peakY, barW, 2);
    }
  }

  // Right-edge live broadband level bar on the same dB scale
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(liveX, topPad, liveW, bottomY - topPad);

  const liveNormRms = dbToNormalized(liveRmsDb, RTA_FLOOR_DB);
  const liveZone = classifyAudioLevelZone(livePeakDb, liveClipped);
  const liveColor = liveZone === "clip" ? "#f87171" : liveZone === "hot" ? "#fbbf24" : liveZone === "good" ? "#4ade80" : "#d4d4d8";

  if (liveNormRms > 0.005) {
    const liveH = Math.max(1, Math.round(liveNormRms * plotH));
    ctx.fillStyle = liveColor;
    ctx.fillRect(liveX, bottomY - liveH, liveW, liveH);
  }

  if (livePeakHold > 0.01) {
    const holdY = Math.round(bottomY - livePeakHold * plotH);
    ctx.fillStyle = liveClipped ? "#f87171" : "#ffffff";
    ctx.fillRect(liveX, holdY, liveW, 2);
  }
}
