import { html } from "lit-html";
import { map, type Observable } from "rxjs";
import { component, observe } from "../../ui-kit";
import "./capture-options.component.css";
import type {
  CapabilityReport,
  CaptureConfig,
  ContentHintOption,
  CursorHint,
  DisplaySurfaceHint,
  FocusBehaviorOption,
  FrameRateOption,
  IncludeExclude,
  MaxResolutionOption,
  TriStateBool,
  WindowAudioOption,
} from "./types";

export interface CaptureOptionsProps {
  readonly config$: Observable<CaptureConfig>;
  readonly isCapturing$: Observable<boolean>;
  readonly capabilities: CapabilityReport;
  readonly onUpdateConfig: (patch: Partial<CaptureConfig>) => void;
  readonly onAddSurface: () => void;
}

export const CaptureOptions = component((props: CaptureOptionsProps) => {
  const displaySurface$ = props.config$.pipe(map((c) => c.displaySurface));
  const monitorTypeSurfaces$ = props.config$.pipe(map((c) => c.monitorTypeSurfaces));
  const selfBrowserSurface$ = props.config$.pipe(map((c) => (c.preferCurrentTab ? "include" : c.selfBrowserSurface)));
  const preferCurrentTab$ = props.config$.pipe(map((c) => c.preferCurrentTab));
  const surfaceSwitching$ = props.config$.pipe(map((c) => c.surfaceSwitching));
  const cursor$ = props.config$.pipe(map((c) => c.cursor));
  const logicalSurface$ = props.config$.pipe(map((c) => c.logicalSurface));
  const requestAudio$ = props.config$.pipe(map((c) => c.requestAudio));
  const audioDisabled$ = props.config$.pipe(map((c) => !c.requestAudio));
  const systemAudio$ = props.config$.pipe(map((c) => c.systemAudio));
  const windowAudio$ = props.config$.pipe(map((c) => c.windowAudio));
  const suppressLocalAudioPlayback$ = props.config$.pipe(map((c) => c.suppressLocalAudioPlayback));
  const restrictOwnAudio$ = props.config$.pipe(map((c) => c.restrictOwnAudio));
  const frameRate$ = props.config$.pipe(map((c) => String(c.frameRate)));
  const maxResolution$ = props.config$.pipe(map((c) => c.maxResolution));
  const focusBehavior$ = props.config$.pipe(map((c) => c.focusBehavior));
  const contentHint$ = props.config$.pipe(map((c) => c.contentHint));
  const addDisabled$ = props.isCapturing$.pipe(map((busy) => busy || !props.capabilities.getDisplayMedia));
  const addLabel$ = props.isCapturing$.pipe(map((busy) => (busy ? "Waiting for picker..." : "+ Add Screen / Window / Tab")));

  return html`
    <section class="capture-options">
      <details open>
        <summary class="options-summary">
          <span class="summary-title">Pre-Capture <code>getDisplayMedia</code> Options</span>
          <span class="summary-actions" @click=${(e: Event) => e.stopPropagation()}>
            <button
              class="btn-add-surface"
              ?disabled=${observe(addDisabled$)}
              @click=${() => props.onAddSurface()}
              title=${
                props.capabilities.getDisplayMedia
                  ? "Open browser screen/window/tab picker with these options"
                  : "getDisplayMedia is unsupported in this browser"
              }
            >
              ${observe(addLabel$)}
            </button>
          </span>
        </summary>

        <div class="options-grid">
          <fieldset class="option-group">
            <legend>Surface Picker Hints</legend>
            <div class="controls-row">
              <label>
                <span>displaySurface</span>
                <select
                  .value=${observe(displaySurface$)}
                  @change=${(e: Event) => props.onUpdateConfig({ displaySurface: (e.target as HTMLSelectElement).value as DisplaySurfaceHint })}
                >
                  <option value="auto">auto</option>
                  <option value="monitor">monitor</option>
                  <option value="window">window</option>
                  <option value="browser">browser (tab)</option>
                </select>
              </label>

              <label>
                <span>monitorTypeSurfaces</span>
                <select
                  .value=${observe(monitorTypeSurfaces$)}
                  @change=${(e: Event) => props.onUpdateConfig({ monitorTypeSurfaces: (e.target as HTMLSelectElement).value as IncludeExclude })}
                >
                  <option value="include">include</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label>
                <span>selfBrowserSurface</span>
                <select
                  .value=${observe(selfBrowserSurface$)}
                  ?disabled=${observe(preferCurrentTab$)}
                  @change=${(e: Event) => props.onUpdateConfig({ selfBrowserSurface: (e.target as HTMLSelectElement).value as IncludeExclude })}
                >
                  <option value="exclude">exclude</option>
                  <option value="include">include</option>
                </select>
              </label>

              <label>
                <span>surfaceSwitching</span>
                <select
                  .value=${observe(surfaceSwitching$)}
                  @change=${(e: Event) => props.onUpdateConfig({ surfaceSwitching: (e.target as HTMLSelectElement).value as IncludeExclude })}
                >
                  <option value="include">include</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label class="checkbox-label" title="Forces selfBrowserSurface: include to satisfy Chromium constraints">
                <input
                  type="checkbox"
                  .checked=${observe(preferCurrentTab$)}
                  @change=${(e: Event) => {
                    const checked = (e.target as HTMLInputElement).checked;
                    props.onUpdateConfig(checked ? { preferCurrentTab: true, selfBrowserSurface: "include" } : { preferCurrentTab: false });
                  }}
                />
                <span>preferCurrentTab</span>
              </label>
            </div>
          </fieldset>

          <fieldset class="option-group">
            <legend>Video Track &amp; CaptureController</legend>
            <div class="controls-row">
              <label>
                <span>cursor</span>
                <select
                  .value=${observe(cursor$)}
                  @change=${(e: Event) => props.onUpdateConfig({ cursor: (e.target as HTMLSelectElement).value as CursorHint })}
                >
                  <option value="always">always</option>
                  <option value="motion">motion</option>
                  <option value="never">never</option>
                </select>
              </label>

              <label>
                <span>logicalSurface</span>
                <select
                  .value=${observe(logicalSurface$)}
                  @change=${(e: Event) => props.onUpdateConfig({ logicalSurface: (e.target as HTMLSelectElement).value as TriStateBool })}
                >
                  <option value="auto">auto</option>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              </label>

              <label>
                <span>frameRate</span>
                <select
                  .value=${observe(frameRate$)}
                  @change=${(e: Event) => {
                    const raw = (e.target as HTMLSelectElement).value;
                    const frameRate: FrameRateOption = raw === "auto" ? "auto" : (Number(raw) as 15 | 30 | 60 | 120);
                    props.onUpdateConfig({ frameRate });
                  }}
                >
                  <option value="auto">auto</option>
                  <option value="15">15 fps</option>
                  <option value="30">30 fps</option>
                  <option value="60">60 fps</option>
                  <option value="120">120 fps</option>
                </select>
              </label>

              <label>
                <span>max resolution</span>
                <select
                  .value=${observe(maxResolution$)}
                  @change=${(e: Event) => props.onUpdateConfig({ maxResolution: (e.target as HTMLSelectElement).value as MaxResolutionOption })}
                >
                  <option value="native">native</option>
                  <option value="1920x1080">1920×1080</option>
                  <option value="2560x1440">2560×1440</option>
                  <option value="3840x2160">3840×2160</option>
                </select>
              </label>

              <label>
                <span>focusBehavior</span>
                <select
                  .value=${observe(focusBehavior$)}
                  @change=${(e: Event) => props.onUpdateConfig({ focusBehavior: (e.target as HTMLSelectElement).value as FocusBehaviorOption })}
                >
                  <option value="default">default</option>
                  <option value="no-focus-change">no-focus-change</option>
                  <option value="focus-captured-surface">focus-captured-surface</option>
                </select>
              </label>

              <label>
                <span>contentHint</span>
                <select
                  .value=${observe(contentHint$)}
                  @change=${(e: Event) => props.onUpdateConfig({ contentHint: (e.target as HTMLSelectElement).value as ContentHintOption })}
                >
                  <option value="">auto</option>
                  <option value="detail">detail (sharp)</option>
                  <option value="text">text (code)</option>
                  <option value="motion">motion (smooth)</option>
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset class="option-group">
            <legend>Captured Audio Options</legend>
            <div class="controls-row">
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(requestAudio$)}
                  @change=${(e: Event) => props.onUpdateConfig({ requestAudio: (e.target as HTMLInputElement).checked })}
                />
                <span>Request Audio</span>
              </label>

              <label>
                <span>systemAudio</span>
                <select
                  .value=${observe(systemAudio$)}
                  ?disabled=${observe(audioDisabled$)}
                  @change=${(e: Event) => props.onUpdateConfig({ systemAudio: (e.target as HTMLSelectElement).value as IncludeExclude })}
                >
                  <option value="include">include</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label>
                <span>windowAudio</span>
                <select
                  .value=${observe(windowAudio$)}
                  ?disabled=${observe(audioDisabled$)}
                  @change=${(e: Event) => props.onUpdateConfig({ windowAudio: (e.target as HTMLSelectElement).value as WindowAudioOption })}
                >
                  <option value="window">window</option>
                  <option value="system">system</option>
                  <option value="exclude">exclude</option>
                </select>
              </label>

              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(suppressLocalAudioPlayback$)}
                  ?disabled=${observe(audioDisabled$)}
                  @change=${(e: Event) => props.onUpdateConfig({ suppressLocalAudioPlayback: (e.target as HTMLInputElement).checked })}
                />
                <span>suppressLocalAudioPlayback</span>
              </label>

              <label class="checkbox-label">
                <input
                  type="checkbox"
                  .checked=${observe(restrictOwnAudio$)}
                  ?disabled=${observe(audioDisabled$)}
                  @change=${(e: Event) => props.onUpdateConfig({ restrictOwnAudio: (e.target as HTMLInputElement).checked })}
                />
                <span>restrictOwnAudio</span>
              </label>
            </div>
          </fieldset>
        </div>
      </details>
    </section>
  `;
});
