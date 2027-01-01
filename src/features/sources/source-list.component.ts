import { html } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, fromEvent, map, tap, type Observable } from "rxjs";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { isEditableTarget } from "../../shared/format";
import { component, observe, withEffect } from "../../ui-kit";
import type { DeviceManager } from "../devices/device-manager";
import type { AudioEngine } from "./audio/audio-engine";
import { SourceRow } from "./source-row.component";
import type { AudioSourceHandle, CameraSourceHandle, ScreenSourceHandle, SourceHandle } from "./types";
import "./source-list.component.css";

export interface SourceListProps {
  readonly sources$: Observable<readonly SourceHandle[]>;
  readonly allowMultipleExpanded$: Observable<boolean>;
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly audioEngine: AudioEngine;
  readonly capabilities: EnvironmentCapabilities;
  readonly devices: DeviceManager;
  readonly onMoveSource: (id: string, direction: -1 | 1) => void;
  readonly onRemoveSource: (id: string) => void;
  readonly onSnapSource: (source: CameraSourceHandle | ScreenSourceHandle, videoEl: HTMLVideoElement | null) => void;
  readonly onRecaptureScreen: (source: ScreenSourceHandle) => void;
  readonly onRecaptureSystemAudio: (source: AudioSourceHandle) => void;
}

/**
 * Pure accordion transition helper for expanding/collapsing source rows.
 */
export function toggleExpandedId(current: readonly string[], id: string, allowMultiple: boolean): readonly string[] {
  if (current.includes(id)) return current.filter((x) => x !== id);
  return allowMultiple ? [...current, id] : [id];
}

/**
 * Renders the list of active sources and owns local accordion expansion state.
 */
export const SourceList = component((props: SourceListProps) => {
  const expandedIds$ = new BehaviorSubject<readonly string[]>([]);
  let allowMultiple = false;

  const syncMultiEffect$ = props.allowMultipleExpanded$.pipe(
    tap((allow) => {
      allowMultiple = allow;
      if (!allow && expandedIds$.value.length > 1) {
        expandedIds$.next([expandedIds$.value[expandedIds$.value.length - 1]]);
      }
    }),
  );

  // Prune expanded IDs when sources are removed
  const pruneRemovedEffect$ = props.sources$.pipe(
    tap((sources) => {
      const validIds = new Set(sources.map((s) => s.id));
      const filtered = expandedIds$.value.filter((id) => validIds.has(id));
      if (filtered.length !== expandedIds$.value.length) {
        expandedIds$.next(filtered);
      }
    }),
  );

  const escapeCollapseEffect$ = fromEvent<KeyboardEvent>(window, "keydown").pipe(
    tap((event) => {
      if (event.key !== "Escape" || expandedIds$.value.length === 0) return;
      if (isEditableTarget(event.target) || document.querySelector("dialog[open]") || document.querySelector(".notifications-bar .drawer")) return;
      expandedIds$.next([]);
    }),
  );

  const listView$ = props.sources$.pipe(
    map((sources) =>
      sources.length === 0
        ? html`
            <div class="empty-state">
              <p>No active sources. Add one or more cameras, screens (with optional tab/system audio), or microphones above.</p>
              <p class="muted">All armed sources record in parallel as separate files for post-processing. Click any row header to expand and tweak.</p>
            </div>
          `
        : html`
            <ul class="source-list-items">
              ${repeat(
                sources,
                (source) => source.id,
                (source) =>
                  SourceRow({
                    source,
                    audioEngine: props.audioEngine,
                    capabilities: props.capabilities,
                    devices: props.devices,
                    expandedIds$,
                    isRecordingOrPaused$: props.isRecordingOrPaused$,
                    onToggleExpand: (shiftMulti) => expandedIds$.next(toggleExpandedId(expandedIds$.value, source.id, shiftMulti || allowMultiple)),
                    onMove: (dir) => props.onMoveSource(source.id, dir),
                    onRemove: () => props.onRemoveSource(source.id),
                    onSnapSource: props.onSnapSource,
                    onRecaptureScreen: props.onRecaptureScreen,
                    onRecaptureSystemAudio: props.onRecaptureSystemAudio,
                  }),
              )}
            </ul>
          `,
    ),
  );

  const template = html`<div class="source-list">${observe(listView$)}</div>`;
  return withEffect(template, syncMultiEffect$, pruneRemovedEffect$, escapeCollapseEffect$);
});
