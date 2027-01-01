import { html, nothing } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import { DEFAULT_MIC_DSP, DEFAULT_SYSTEM_AUDIO_OPTIONS, RAW_LOOPBACK_MIC_DSP } from "../core/audio-constraints";
import type {
  AudioRecordEngine,
  AudioSourceState,
  DeviceOption,
  EchoCancellationMode,
  MicDspSettings,
  SourceEntry,
  SystemAudioOptionsInput,
} from "../core/types";
import { dbToNormalized } from "../core/wav-encoder";
import type { AudioEngine } from "../media/audio-engine";
import { component, observe, withEffect } from "../ui-kit";
import "./audio-panel.component.css";

const AUDIO_BITRATE_OPTIONS = [
  { label: "128 kbps", value: 128_000 },
  { label: "192 kbps", value: 192_000 },
  { label: "256 kbps", value: 256_000 },
  { label: "320 kbps", value: 320_000 },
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
  readonly onUpdateSystemAudioOptions: (patch: Partial<SystemAudioOptionsInput>) => void;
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
  const scopeRef = createRef<HTMLCanvasElement>();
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
        <abbr title="Root Mean Square (average loudness)">RMS</abbr> ${rmsStr}
        <abbr title="Decibels relative to Full Scale (0 dBFS is clipping ceiling)">dBFS</abbr> · Peak ${peakStr}
        <abbr title="Decibels relative to Full Scale (0 dBFS is clipping ceiling)">dBFS</abbr> · Clips ${clips}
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
            <label>
              Codec
              <select .value=${mime} @change=${(e: Event) => props.onUpdateRecordingSettings({ audioMimeType: (e.target as HTMLSelectElement).value })}>
                ${
                  props.audioMimeTypes.length === 0
                    ? html`<option value="">Browser default</option>`
                    : props.audioMimeTypes.map((m) => html`<option value=${m}>${m}</option>`)
                }
              </select>
            </label>
            <label>
              Bitrate (<abbr title="Kilobits per second">kbps</abbr>)
              <select
                .value=${String(bps)}
                @change=${(e: Event) => props.onUpdateRecordingSettings({ audioBitsPerSecond: Number((e.target as HTMLSelectElement).value) })}
              >
                ${AUDIO_BITRATE_OPTIONS.map((o) => html`<option value=${String(o.value)}>${o.label}</option>`)}
              </select>
            </label>
          `,
    ),
  );

  const scopeEffect$ = new Observable<void>(() => {
    const waveBuf = new Float32Array(256);
    let rafId = 0;

    const tick = () => {
      const canvas = scopeRef.value;
      const branch = props.audioEngine.getBranch(props.entry.id);
      if (canvas && branch) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          const reading = branch.sampleMeter();
          const normRms = dbToNormalized(reading.rmsDb);
          const normPeak = dbToNormalized(reading.peakDb);
          ctx.fillStyle = "rgba(255,255,255,0.1)";
          ctx.fillRect(0, 0, w, 10);
          ctx.fillStyle = reading.clipped ? "#e5484d" : "#d4d4d8";
          ctx.fillRect(0, 0, Math.round(w * normRms), 10);
          ctx.fillRect(Math.max(0, Math.round(w * normPeak) - 2), 0, 2, 10);

          branch.getWaveformSamples(waveBuf);
          const midY = 14 + (h - 16) / 2;
          const amp = (h - 18) / 2;
          ctx.strokeStyle = "rgba(255,255,255,0.18)";
          ctx.beginPath();
          ctx.moveTo(0, midY);
          ctx.lineTo(w, midY);
          ctx.stroke();

          ctx.strokeStyle = "#e4e4e7";
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < waveBuf.length; i += 1) {
            const x = (i / (waveBuf.length - 1)) * w;
            const y = midY - waveBuf[i] * amp;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  const updateDsp = (patch: Partial<MicDspSettings>) => {
    const cur = props.entry.state$.value as AudioSourceState;
    props.onApplyDsp({ ...cur.dsp, ...patch });
  };

  const micDspView$ = state$.pipe(
    map((s) => ({ kind: s.kind, dsp: s.dsp, sysOpts: s.systemAudioOptions })),
    distinctUntilChanged((a, b) => a.kind === b.kind && a.dsp === b.dsp && a.sysOpts === b.sysOpts),
    map(({ kind, dsp, sysOpts }) => {
      if (kind !== "mic") {
        const opts = sysOpts ?? DEFAULT_SYSTEM_AUDIO_OPTIONS;
        return html`
          <details class="sub-details">
            <summary>System Audio Picker Options (for Re-pick)</summary>
            <div class="inline-row">
              <label>
                Window audio
                <select
                  .value=${opts.windowAudio}
                  @change=${(e: Event) =>
                    props.onUpdateSystemAudioOptions({ windowAudio: (e.target as HTMLSelectElement).value as SystemAudioOptionsInput["windowAudio"] })}
                >
                  <option value="window">Window</option>
                  <option value="system">System</option>
                  <option value="exclude">Exclude</option>
                </select>
              </label>
              <label title="Filter out audio originating from this recorder page itself">
                <input
                  type="checkbox"
                  .checked=${opts.restrictOwnAudio}
                  @change=${(e: Event) => props.onUpdateSystemAudioOptions({ restrictOwnAudio: (e.target as HTMLInputElement).checked })}
                />
                Restrict own audio
              </label>
              <label title="Mute local speaker playback of the captured tab while recording">
                <input
                  type="checkbox"
                  .checked=${opts.suppressLocalAudioPlayback}
                  @change=${(e: Event) => props.onUpdateSystemAudioOptions({ suppressLocalAudioPlayback: (e.target as HTMLInputElement).checked })}
                />
                Suppress local playback
              </label>
              <button type="button" @click=${props.onRecaptureSystemAudio}>Re-pick Audio Source</button>
            </div>
          </details>
        `;
      }

      return html`
        <div class="inline-row">
          <button type="button" title="Enable standard voice Digital Signal Processing (AEC, NR, AGC)" @click=${() => props.onApplyDsp(DEFAULT_MIC_DSP)}>
            Preset: Voice
          </button>
          <button
            type="button"
            title="Disable all voice processing and request 48 kHz stereo — ideal for Linux PipeWire/PulseAudio virtual loopback sinks or music"
            @click=${() => props.onApplyDsp(RAW_LOOPBACK_MIC_DSP)}
          >
            Preset: Raw Stereo (Loopback)
          </button>

          <label>
            Echo cancellation (<abbr title="Acoustic Echo Cancellation">AEC</abbr>)
            <select
              .value=${dsp.echoCancellation}
              @change=${(e: Event) => updateDsp({ echoCancellation: (e.target as HTMLSelectElement).value as EchoCancellationMode })}
            >
              <option value="false">Off</option>
              <option value="true">On (standard)</option>
              <option value="remote-only">Remote only</option>
              <option value="all">All system audio</option>
            </select>
          </label>

          <label>
            <input
              type="checkbox"
              .checked=${dsp.noiseSuppression}
              @change=${(e: Event) => updateDsp({ noiseSuppression: (e.target as HTMLInputElement).checked })}
            />
            Noise suppression (<abbr title="Noise Reduction / Noise Suppression">NR</abbr>)
          </label>

          <label>
            <input
              type="checkbox"
              .checked=${dsp.autoGainControl}
              @change=${(e: Event) => updateDsp({ autoGainControl: (e.target as HTMLInputElement).checked })}
            />
            Auto gain (<abbr title="Automatic Gain Control">AGC</abbr>)
          </label>

          <label>
            <input
              type="checkbox"
              .checked=${dsp.voiceIsolation}
              @change=${(e: Event) => updateDsp({ voiceIsolation: (e.target as HTMLInputElement).checked })}
            />
            Voice isolation (<abbr title="Voice Isolation (OS-level vocal extraction)">VI</abbr>)
          </label>

          <label>
            Channels
            <select
              .value=${String(dsp.channelCount)}
              @change=${(e: Event) => {
                const v = (e.target as HTMLSelectElement).value;
                updateDsp({ channelCount: v === "auto" ? "auto" : Number(v) });
              }}
            >
              <option value="auto">Auto</option>
              <option value="1">1 (Mono)</option>
              <option value="2">2 (Stereo)</option>
            </select>
          </label>

          <label>
            Sample rate (<abbr title="Kilohertz (thousands of samples per second)">kHz</abbr>)
            <select
              .value=${String(dsp.sampleRate)}
              @change=${(e: Event) => {
                const v = (e.target as HTMLSelectElement).value;
                updateDsp({ sampleRate: v === "auto" ? "auto" : Number(v) });
              }}
            >
              <option value="auto">Auto</option>
              <option value="44100">44.1 kHz</option>
              <option value="48000">48 kHz</option>
            </select>
          </label>
        </div>
      `;
    }),
  );

  const template = html`
    <div class="audio-panel">
      <div class="meter-row">
        <canvas ${ref(scopeRef)} width="520" height="64"></canvas>
        <div class="meter-meta">
          <span class="mono">${observe(meterReadout$)}</span>
          <button type="button" @click=${props.onResetClips}>Reset Clips</button>
        </div>
      </div>

      <div class="inline-row">
        <label>
          Name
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
        </label>

        ${
          props.entry.kind === "mic"
            ? html`
                <label>
                  Device
                  <select @change=${(e: Event) => props.onSwitchMicDevice((e.target as HTMLSelectElement).value)}>
                    ${observe(micDeviceOptions$)}
                  </select>
                </label>
              `
            : html`<button type="button" @click=${props.onRecaptureSystemAudio}>Change Audio Source</button>`
        }

        <label>
          Software gain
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
          <span class="mono">${observe(gainLabel$)}</span>
        </label>

        <button type="button" @click=${() => props.onSetGain(1)}>100%</button>

        <label>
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

        <label title="Default OFF records the unmodified hardware track; enable to bake software gain/mute into the recording">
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
          Record software gain
        </label>
      </div>

      <div class="inline-row">
        <label>
          Recording format
          <select
            .value=${observe(
              state$.pipe(
                map((s) => s.audioEngine),
                distinctUntilChanged(),
              ),
            )}
            @change=${(e: Event) => props.onUpdateRecordingSettings({ audioEngine: (e.target as HTMLSelectElement).value as AudioRecordEngine })}
          >
            <option value="wav-16" title="Waveform Audio File Format, 16-bit uncompressed Pulse-Code Modulation">Lossless WAV (16-bit PCM)</option>
            <option value="wav-32f" title="Waveform Audio File Format, 32-bit IEEE floating-point samples">Lossless WAV (32-bit float)</option>
            <option value="media-recorder">Compressed (MediaRecorder)</option>
          </select>
        </label>
        ${observe(compressedOptions$)}
      </div>

      <div class="inline-row">
        <label>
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
          Headphone monitor
        </label>

        ${
          props.setSinkIdSupported
            ? html`
                <label>
                  Output device
                  <select
                    @change=${(e: Event) => {
                      const cur = props.entry.state$.value as AudioSourceState;
                      props.onSetMonitor(cur.monitorEnabled, (e.target as HTMLSelectElement).value);
                    }}
                  >
                    ${observe(speakerOptions$)}
                  </select>
                </label>
              `
            : nothing
        }
      </div>

      ${observe(micDspView$)}

      <details class="sub-details">
        <summary>Raw Track Settings &amp; Capabilities</summary>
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
  `;

  return withEffect(template, scopeEffect$);
});
