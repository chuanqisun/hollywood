import { html } from "lit-html";
import { combineLatest, map, type Observable } from "rxjs";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { formatBytes, formatDuration } from "../../shared/format";
import { select } from "../../shared/rx";
import { component, observe } from "../../ui-kit";
import type { RecordingSession } from "./recording-session";
import "./top-bar.component.css";

export interface TopBarProps {
  readonly capabilities: EnvironmentCapabilities;
  readonly session: RecordingSession;
  readonly armedCount$: Observable<number>;
  readonly cameraCount$: Observable<number>;
  readonly menuDialogId: string;
  readonly onAddCamera: () => void;
  readonly onAddScreen: () => void;
  readonly onAddMic: () => void;
  readonly onRecordToggle: () => void;
  readonly onSnapAll: () => void;
}

export const TopBar = component((props: TopBarProps) => {
  const { session } = props;
  const recordLabel$ = select(combineLatest([session.transport$, props.armedCount$]), ([t, armed]) =>
    t.status === "stopping" ? "Stopping…" : t.status === "recording" || t.status === "paused" ? "Stop" : `Record (${armed})`,
  );
  const recordDisabled$ = select(
    combineLatest([session.transport$, props.armedCount$]),
    ([t, armed]) => t.status === "stopping" || (t.status === "idle" && armed === 0),
  );

  return html`
    <header class="top-bar">
      <div class="bar-primary">
        <div class="bar-group">
          <strong>Recorder</strong>
          <button type="button" @click=${props.onAddCamera}>+ Camera</button>
          <button
            type="button"
            title="Share a screen, window, or tab. If you include audio, both Screen and Audio are added as separate items."
            ?disabled=${!props.capabilities.getDisplayMedia}
            @click=${props.onAddScreen}
          >
            + Screen
          </button>
          <button type="button" @click=${props.onAddMic}>+ Mic</button>
        </div>

        <div class="bar-group">
          <span class=${observe(select(session.transport$, (t) => (t.status === "recording" ? "mono is-recording" : "mono")))}>
            ${observe(select(session.transport$, (t) => formatDuration(t.elapsedMs)))}
          </span>
          <span class="mono muted">${observe(select(session.transport$, (t) => (t.totalBytes > 0 ? formatBytes(t.totalBytes) : "")))}</span>

          <button
            type="button"
            class=${observe(session.isRecordingOrPaused$.pipe(map((active) => (active ? "is-recording-btn" : ""))))}
            ?disabled=${observe(recordDisabled$)}
            title="Start or stop parallel recording of all armed sources (Shortcut: Space)"
            @click=${props.onRecordToggle}
          >
            ${observe(recordLabel$)}
          </button>

          <button
            type="button"
            ?hidden=${observe(session.isRecordingOrPaused$.pipe(map((active) => !active)))}
            ?disabled=${observe(select(session.transport$, (t) => t.status === "stopping"))}
            @click=${() => session.togglePause()}
          >
            ${observe(select(session.transport$, (t) => (t.status === "paused" ? "Resume" : "Pause")))}
          </button>

          <button
            type="button"
            title="Capture still photos from all open cameras simultaneously (Shortcut: P)"
            ?disabled=${observe(props.cameraCount$.pipe(map((n) => n === 0)))}
            @click=${props.onSnapAll}
          >
            Snap All
          </button>

          <button type="button" commandfor=${props.menuDialogId} command="show-modal">Menu</button>
        </div>
      </div>
    </header>
  `;
});
