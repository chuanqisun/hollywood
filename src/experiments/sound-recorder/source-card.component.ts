import { html, nothing } from "lit-html";
import { BehaviorSubject, Observable, combineLatest, distinctUntilChanged, map, tap } from "rxjs";
import { component, observe, withEffect } from "../../ui-kit";
import { applyMicConstraintsWithFallback, extractSafeTrackSettings } from "./audio-constraints";
import { INITIAL_METER_READING, computeAudioLevel } from "./audio-meter";
import { formatDeviceLabel } from "./device-manager";
import { LevelMeterComponent } from "./level-meter.component";
import { formatBytes } from "./session-manifest";
import "./source-card.component.css";
import type {
  AudioSourceEntry,
  AudioSourceState,
  ChannelCountOption,
  EchoCancellationMode,
  LatencyOption,
  MicConstraintSettings,
  SampleRateOption,
  SampleSizeOption,
} from "./types";

export interface SourceCardProps {
  readonly entry: AudioSourceEntry;
  readonly audioOutputs$: Observable<readonly MediaDeviceInfo[]>;
  readonly globalSinkId$: Observable<string>;
  readonly supportedConstraints: Record<string, boolean>;
  readonly setSinkIdSupported: boolean;
  readonly isRecording$: Observable<boolean>;
  readonly onRemove: (id: string) => void;
}

export const SourceCardComponent = component((props: SourceCardProps) => {
  const { entry } = props;
  const monitorError$ = new BehaviorSubject<string | null>(null);
  const applyingConstraints$ = new BehaviorSubject<boolean>(false);

  const patchState = (patch: Partial<AudioSourceState>) => {
    if (entry.state$.closed) return;
    entry.state$.next({
      ...entry.state$.value,
      ...patch,
    });
  };

  // Derived stable streams for child & bindings
  const muted$ = entry.state$.pipe(
    map((s) => s.muted || s.ended),
    distinctUntilChanged(),
  );
  const label$ = entry.state$.pipe(
    map((s) => s.label),
    distinctUntilChanged(),
  );
  const gainPercentValue$ = entry.state$.pipe(
    map((s) => String(Math.round(s.gain * 100))),
    distinctUntilChanged(),
  );
  const gainPercentLabel$ = entry.state$.pipe(
    map((s) => `${Math.round(s.gain * 100)}%`),
    distinctUntilChanged(),
  );
  const ended$ = entry.state$.pipe(
    map((s) => s.ended),
    distinctUntilChanged(),
  );
  const cardClass$ = entry.state$.pipe(
    map((s) => {
      const classes = ["source-card", `kind-${s.kind}`];
      if (s.recordingActive) classes.push("is-recording");
      if (s.ended) classes.push("is-ended");
      if (!s.armed) classes.push("is-disarmed");
      return classes.join(" ");
    }),
    distinctUntilChanged(),
  );

  // Effect 1: Live AnalyserNode rAF meter loop
  const meterLoopEffect$ = new Observable<void>(() => {
    let rafId = 0;
    const buffer = new Float32Array(entry.graph.analyserNode.fftSize);
    let peakHoldDb = INITIAL_METER_READING.peakHoldDb;

    const tick = () => {
      const state = entry.state$.value;
      if (state.ended || state.muted) {
        peakHoldDb = INITIAL_METER_READING.peakHoldDb;
        entry.meter$.next(INITIAL_METER_READING);
      } else {
        entry.graph.analyserNode.getFloatTimeDomainData(buffer);
        const reading = computeAudioLevel(buffer, peakHoldDb);
        peakHoldDb = reading.peakHoldDb;
        entry.meter$.next(reading);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  });

  // Effect 2: Sync GainNode & MediaStreamTrack.enabled with state
  const gainAndMuteEffect$ = entry.state$.pipe(
    map((s) => ({ gain: s.gain, muted: s.muted, ended: s.ended })),
    distinctUntilChanged((a, b) => a.gain === b.gain && a.muted === b.muted && a.ended === b.ended),
    tap(({ gain, muted, ended }) => {
      if (!ended) {
        entry.audioTrack.enabled = !muted;
      }
      entry.graph.setGain(muted || ended ? 0 : gain);
    }),
  );

  // Effect 3: Sync live headphone monitor + output sink routing
  const monitorEffect$ = combineLatest([
    entry.state$.pipe(
      map((s) => ({ monitoring: s.monitoring, monitorSinkId: s.monitorSinkId, ended: s.ended })),
      distinctUntilChanged((a, b) => a.monitoring === b.monitoring && a.monitorSinkId === b.monitorSinkId && a.ended === b.ended),
    ),
    props.globalSinkId$,
  ]).pipe(
    tap(([local, globalSinkId]) => {
      const effectiveSink = local.monitorSinkId || globalSinkId;
      const shouldMonitor = local.monitoring && !local.ended;
      void entry.graph.setMonitoring(shouldMonitor, effectiveSink).then((err) => {
        monitorError$.next(err);
      });
    }),
  );

  // Handlers
  const applyMicUpdate = async (patch: Partial<MicConstraintSettings>) => {
    const nextConstraints: MicConstraintSettings = {
      ...entry.state$.value.constraints,
      ...patch,
    };
    patchState({ constraints: nextConstraints, constraintError: null });
    applyingConstraints$.next(true);

    try {
      const result = await applyMicConstraintsWithFallback(entry.audioTrack, nextConstraints, props.supportedConstraints);
      patchState({
        appliedSettings: result.appliedSettings,
        constraintStatus: result.warning ?? result.statusMessage,
        constraintError: null,
      });
    } catch (error) {
      patchState({
        constraintError: error instanceof Error ? error.message : String(error),
        constraintStatus: null,
      });
    } finally {
      applyingConstraints$.next(false);
    }
  };

  const applyDisplayTrackFlag = async (key: "suppressLocalAudioPlayback" | "restrictOwnAudio", value: boolean) => {
    const currentDisplay = entry.state$.value.displayOptions;
    if (!currentDisplay) return;
    const nextDisplay = { ...currentDisplay, [key]: value };
    patchState({ displayOptions: nextDisplay, constraintError: null });

    try {
      await entry.audioTrack.applyConstraints({ [key]: value } as MediaTrackConstraints);
      patchState({
        appliedSettings: extractSafeTrackSettings(entry.audioTrack),
        constraintStatus: `Updated ${key}=${String(value)} live.`,
        constraintError: null,
      });
    } catch (error) {
      patchState({
        constraintError: `Live update of ${key} failed (${error instanceof Error ? error.message : String(error)}). Re-capture with option pre-configured.`,
      });
    }
  };

  // Sub-views bound closely to data
  const recStatusView$ = entry.state$.pipe(
    map((s) => ({ active: s.recordingActive, bytes: s.recordingBytes, note: s.captureBackendNote })),
    distinctUntilChanged((a, b) => a.active === b.active && a.bytes === b.bytes && a.note === b.note),
    map((s) =>
      s.active
        ? html`
            <div class="rec-live-bar">
              <span class="rec-dot">● REC</span>
              <span>${formatBytes(s.bytes)}</span>
              ${s.note ? html`<span class="backend-note">${s.note}</span>` : nothing}
            </div>
          `
        : nothing,
    ),
  );

  const endedNotice$ = ended$.pipe(
    map((ended) =>
      ended ? html`<div class="ended-banner">Capture ended (device disconnected or browser "Stop sharing" clicked). Remove card to clean up.</div>` : nothing,
    ),
  );

  const monitorSinkOptions$ = combineLatest([
    props.audioOutputs$,
    entry.state$.pipe(
      map((s) => s.monitorSinkId),
      distinctUntilChanged(),
    ),
  ]).pipe(
    map(
      ([outputs, selectedSink]) => html`
        <option value="" ?selected=${selectedSink === ""}>Follow Global Sink</option>
        ${outputs.map(
          (dev, idx) => html`<option value=${dev.deviceId} ?selected=${selectedSink === dev.deviceId}>${formatDeviceLabel(dev, idx, "Output")}</option>`,
        )}
      `,
    ),
  );

  const monitorErrorView$ = monitorError$.pipe(
    distinctUntilChanged(),
    map((err) => (err ? html`<div class="inline-warn">${err}</div>` : nothing)),
  );

  const constraintFeedback$ = entry.state$.pipe(
    map((s) => ({ status: s.constraintStatus, error: s.constraintError })),
    distinctUntilChanged((a, b) => a.status === b.status && a.error === b.error),
    map(
      (s) => html`
        ${s.status ? html`<div class="inline-status">${s.status}</div>` : nothing} ${s.error ? html`<div class="inline-error">${s.error}</div>` : nothing}
      `,
    ),
  );

  const micConstraintsSection$ =
    entry.kind === "mic"
      ? combineLatest([
          entry.state$.pipe(
            map((s) => ({ c: s.constraints, ended: s.ended, caps: s.capabilities })),
            distinctUntilChanged((a, b) => a.c === b.c && a.ended === b.ended && a.caps === b.caps),
          ),
          applyingConstraints$,
        ]).pipe(
          map(([{ c, ended, caps }, applying]) => {
            const disabled = ended || applying;
            const voiceIsoSupported = Boolean(props.supportedConstraints.voiceIsolation);
            const latencySupported = Boolean(props.supportedConstraints.latency);
            const channelChoices = getChannelChoices(caps);

            return html`
              <div class="constraints-panel">
                <div class="constraints-title">Audio Constraints &amp; DSP (Live <code>applyConstraints</code>)</div>
                <div class="constraints-grid">
                  <label>
                    <span>echoCancellation</span>
                    <select
                      ?disabled=${disabled}
                      @change=${(e: Event) => void applyMicUpdate({ echoCancellation: (e.target as HTMLSelectElement).value as EchoCancellationMode })}
                    >
                      <option value="false" ?selected=${c.echoCancellation === "false"}>false (off)</option>
                      <option value="true" ?selected=${c.echoCancellation === "true"}>true (browser default)</option>
                      <option value="remote-only" ?selected=${c.echoCancellation === "remote-only"}>remote-only</option>
                      <option value="all" ?selected=${c.echoCancellation === "all"}>all</option>
                    </select>
                  </label>

                  <label>
                    <span>channelCount</span>
                    <select
                      ?disabled=${disabled}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        void applyMicUpdate({ channelCount: (val === "auto" ? "auto" : Number(val)) as ChannelCountOption });
                      }}
                    >
                      <option value="auto" ?selected=${c.channelCount === "auto"}>Auto</option>
                      ${channelChoices.map(
                        (ch) => html`
                          <option value=${String(ch)} ?selected=${c.channelCount === ch}>
                            ${ch === 1 ? "1 (Mono)" : ch === 2 ? "2 (Stereo)" : `${ch} channels`}
                          </option>
                        `,
                      )}
                    </select>
                  </label>

                  <label>
                    <span>sampleRate</span>
                    <select
                      ?disabled=${disabled}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        void applyMicUpdate({ sampleRate: (val === "auto" ? "auto" : Number(val)) as SampleRateOption });
                      }}
                    >
                      <option value="auto" ?selected=${c.sampleRate === "auto"}>Auto</option>
                      <option value="44100" ?selected=${c.sampleRate === 44100}>44,100 Hz</option>
                      <option value="48000" ?selected=${c.sampleRate === 48000}>48,000 Hz</option>
                      <option value="96000" ?selected=${c.sampleRate === 96000}>96,000 Hz</option>
                    </select>
                  </label>

                  <label>
                    <span>sampleSize</span>
                    <select
                      ?disabled=${disabled}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        void applyMicUpdate({ sampleSize: (val === "auto" ? "auto" : Number(val)) as SampleSizeOption });
                      }}
                    >
                      <option value="auto" ?selected=${c.sampleSize === "auto"}>Auto</option>
                      <option value="16" ?selected=${c.sampleSize === 16}>16-bit</option>
                      <option value="24" ?selected=${c.sampleSize === 24}>24-bit</option>
                    </select>
                  </label>

                  <label>
                    <span>latency${latencySupported ? "" : " (probe: no)"}</span>
                    <select
                      ?disabled=${disabled}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        void applyMicUpdate({ latency: (val === "auto" ? "auto" : Number(val)) as LatencyOption });
                      }}
                    >
                      <option value="auto" ?selected=${c.latency === "auto"}>Auto</option>
                      <option value="0.005" ?selected=${c.latency === 0.005}>5 ms</option>
                      <option value="0.01" ?selected=${c.latency === 0.01}>10 ms</option>
                      <option value="0.02" ?selected=${c.latency === 0.02}>20 ms</option>
                      <option value="0.05" ?selected=${c.latency === 0.05}>50 ms</option>
                    </select>
                  </label>
                </div>

                <div class="dsp-toggles">
                  <label class="toggle-item">
                    <input
                      type="checkbox"
                      ?disabled=${disabled}
                      .checked=${c.noiseSuppression}
                      @change=${(e: Event) => void applyMicUpdate({ noiseSuppression: (e.target as HTMLInputElement).checked })}
                    />
                    <span>noiseSuppression</span>
                  </label>

                  <label class="toggle-item">
                    <input
                      type="checkbox"
                      ?disabled=${disabled}
                      .checked=${c.autoGainControl}
                      @change=${(e: Event) => void applyMicUpdate({ autoGainControl: (e.target as HTMLInputElement).checked })}
                    />
                    <span>autoGainControl</span>
                  </label>

                  <label
                    class="toggle-item"
                    title=${voiceIsoSupported ? "Browser supports voiceIsolation" : "Not reported in getSupportedConstraints(); fallback handled safely"}
                  >
                    <input
                      type="checkbox"
                      ?disabled=${disabled}
                      .checked=${c.voiceIsolation}
                      @change=${(e: Event) => void applyMicUpdate({ voiceIsolation: (e.target as HTMLInputElement).checked })}
                    />
                    <span>voiceIsolation${voiceIsoSupported ? "" : " (probe: no)"}</span>
                  </label>
                </div>
              </div>
            `;
          }),
        )
      : entry.state$.pipe(
          map((s) => ({ opts: s.displayOptions, ended: s.ended })),
          distinctUntilChanged((a, b) => a.opts === b.opts && a.ended === b.ended),
          map(({ opts, ended }) => {
            if (!opts) return nothing;
            return html`
              <div class="constraints-panel">
                <div class="constraints-title">Display Capture Options</div>
                <div class="display-meta-pills">
                  <span class="meta-pill">systemAudio: ${opts.systemAudio}</span>
                  <span class="meta-pill">windowAudio: ${opts.windowAudio}</span>
                  <span class="meta-pill">selfBrowserSurface: ${opts.selfBrowserSurface}</span>
                  <span class="meta-pill">preferCurrentTab: ${String(opts.preferCurrentTab)}</span>
                </div>
                <div class="dsp-toggles">
                  <label class="toggle-item">
                    <input
                      type="checkbox"
                      ?disabled=${ended}
                      .checked=${opts.restrictOwnAudio}
                      @change=${(e: Event) => void applyDisplayTrackFlag("restrictOwnAudio", (e.target as HTMLInputElement).checked)}
                    />
                    <span>restrictOwnAudio</span>
                  </label>
                  <label class="toggle-item">
                    <input
                      type="checkbox"
                      ?disabled=${ended}
                      .checked=${opts.suppressLocalAudioPlayback}
                      @change=${(e: Event) => void applyDisplayTrackFlag("suppressLocalAudioPlayback", (e.target as HTMLInputElement).checked)}
                    />
                    <span>suppressLocalAudioPlayback</span>
                  </label>
                </div>
              </div>
            `;
          }),
        );

  const inspectorView$ = entry.state$.pipe(
    map((s) => ({ applied: s.appliedSettings, caps: s.capabilities })),
    distinctUntilChanged((a, b) => a.applied === b.applied && a.caps === b.caps),
    map(
      ({ applied, caps }) => html`
        <div class="inspector-grid">
          <div>
            <h4>track.getSettings() (Applied)</h4>
            <pre>${JSON.stringify(applied, null, 2)}</pre>
          </div>
          <div>
            <h4>track.getCapabilities()</h4>
            <pre>${Object.keys(caps).length > 0 ? JSON.stringify(caps, null, 2) : "(getCapabilities unavailable or empty)"}</pre>
          </div>
        </div>
      `,
    ),
  );

  const template = html`
    <article class=${observe(cardClass$)}>
      <header class="card-header">
        <span class=${entry.kind === "mic" ? "kind-badge is-mic" : "kind-badge is-display"}> ${entry.kind === "mic" ? "MIC" : "SYS/TAB"} </span>
        <input
          class="label-input"
          type="text"
          aria-label="Source label (used in output filename)"
          .value=${observe(label$)}
          @input=${(e: Event) => patchState({ label: (e.target as HTMLInputElement).value })}
        />
        <div class="header-actions">
          <button
            type="button"
            class=${observe(
              entry.state$.pipe(
                map((s) => (s.armed ? "btn-arm is-armed" : "btn-arm")),
                distinctUntilChanged(),
              ),
            )}
            ?disabled=${observe(
              combineLatest([ended$, props.isRecording$]).pipe(
                map(([ended, rec]) => ended || rec),
                distinctUntilChanged(),
              ),
            )}
            @click=${() => patchState({ armed: !entry.state$.value.armed })}
          >
            ${observe(
              entry.state$.pipe(
                map((s) => (s.armed ? "Armed" : "Disarmed")),
                distinctUntilChanged(),
              ),
            )}
          </button>
          <button
            type="button"
            class=${observe(
              entry.state$.pipe(
                map((s) => (s.muted ? "btn-mute is-muted" : "btn-mute")),
                distinctUntilChanged(),
              ),
            )}
            ?disabled=${observe(ended$)}
            @click=${() => patchState({ muted: !entry.state$.value.muted })}
          >
            ${observe(
              entry.state$.pipe(
                map((s) => (s.muted ? "Muted" : "Mute")),
                distinctUntilChanged(),
              ),
            )}
          </button>
          <button
            type="button"
            class="btn-remove"
            title="Stop & remove source"
            ?disabled=${observe(props.isRecording$)}
            @click=${() => props.onRemove(entry.id)}
          >
            ×
          </button>
        </div>
      </header>

      ${observe(endedNotice$)} ${observe(recStatusView$)}

      <div class="meter-wrap">${LevelMeterComponent({ meter$: entry.meter$, muted$ })}</div>

      <div class="gain-monitor-panel">
        <div class="gain-row">
          <label class="gain-slider-label">
            <span>Software Gain</span>
            <input
              type="range"
              min="0"
              max="300"
              step="1"
              ?disabled=${observe(ended$)}
              .value=${observe(gainPercentValue$)}
              @input=${(e: Event) => patchState({ gain: Number((e.target as HTMLInputElement).value) / 100 })}
            />
            <strong>${observe(gainPercentLabel$)}</strong>
          </label>
          <button type="button" class="btn-mini" @click=${() => patchState({ gain: 1 })}>100%</button>
        </div>

        <div class="routing-row">
          <label class="toggle-item" title="Unchecked records the raw hardware track untouched; checked records post-GainNode audio">
            <input
              type="checkbox"
              ?disabled=${observe(props.isRecording$)}
              .checked=${observe(
                entry.state$.pipe(
                  map((s) => s.recordProcessed),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => patchState({ recordProcessed: (e.target as HTMLInputElement).checked })}
            />
            <span
              >${observe(
                entry.state$.pipe(
                  map((s) => (s.recordProcessed ? "Record: Software Gain (Processed)" : "Record: Raw Hardware Track")),
                  distinctUntilChanged(),
                ),
              )}</span
            >
          </label>

          <label class="toggle-item monitor-toggle" title="Use headphones before enabling live monitor to avoid acoustic feedback">
            <input
              type="checkbox"
              ?disabled=${observe(ended$)}
              .checked=${observe(
                entry.state$.pipe(
                  map((s) => s.monitoring),
                  distinctUntilChanged(),
                ),
              )}
              @change=${(e: Event) => patchState({ monitoring: (e.target as HTMLInputElement).checked })}
            />
            <span>Live Monitor (Headphones)</span>
          </label>

          <label class="sink-select-label">
            <span>Monitor Sink</span>
            <select ?disabled=${!props.setSinkIdSupported} @change=${(e: Event) => patchState({ monitorSinkId: (e.target as HTMLSelectElement).value })}>
              ${observe(monitorSinkOptions$)}
            </select>
          </label>
        </div>

        ${observe(monitorErrorView$)}
      </div>

      ${observe(micConstraintsSection$)} ${observe(constraintFeedback$)}

      <details class="capabilities-inspector">
        <summary>Capabilities &amp; Live Settings Inspector</summary>
        ${observe(inspectorView$)}
      </details>
    </article>
  `;

  return withEffect(template, meterLoopEffect$, gainAndMuteEffect$, monitorEffect$);
});

function getChannelChoices(capabilities: Record<string, unknown>): number[] {
  const cap = capabilities.channelCount as { min?: number; max?: number } | undefined;
  const max = typeof cap?.max === "number" && Number.isFinite(cap.max) ? Math.min(16, Math.max(2, Math.floor(cap.max))) : 2;
  const min = typeof cap?.min === "number" && Number.isFinite(cap.min) ? Math.max(1, Math.floor(cap.min)) : 1;
  const choices: number[] = [];
  for (let ch = min; ch <= max; ch += 1) {
    choices.push(ch);
  }
  return choices.length > 0 ? choices : [1, 2];
}
