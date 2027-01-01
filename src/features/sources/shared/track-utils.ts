import { BehaviorSubject } from "rxjs";
import type { SourceState, VisualLiveTelemetry } from "../types";

let nextSourceCounter = 1;

export function createSourceId(prefix: string): string {
  return `${prefix}-${nextSourceCounter++}`;
}

export function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

export function readTrackCapabilities(track: MediaStreamTrack): Record<string, unknown> | null {
  try {
    const capTrack = track as unknown as { getCapabilities?: () => Record<string, unknown> };
    return typeof capTrack.getCapabilities === "function" ? (capTrack.getCapabilities() ?? null) : null;
  } catch {
    return null;
  }
}

export function readTrackSettings(track: MediaStreamTrack): Record<string, unknown> | null {
  try {
    return (track.getSettings() as Record<string, unknown>) ?? null;
  } catch {
    return null;
  }
}

export function bindTrackEnded(track: MediaStreamTrack, stream$: BehaviorSubject<MediaStream>, onEnded: () => void): void {
  const owningStream = stream$.value;
  track.addEventListener("ended", () => {
    if (stream$.value === owningStream) onEnded();
  });
}

export function createBaseSourceOps<TState extends SourceState>(
  id: string,
  state$: BehaviorSubject<TState>,
  stream$: BehaviorSubject<MediaStream>,
  hooks: { readonly onTrackEnded?: (sourceId: string) => void; readonly onArmOrEndChanged?: () => void; readonly onDispose?: () => void },
) {
  const markEnded = () => {
    if (!state$.value.ended) {
      state$.next({ ...state$.value, ended: true });
      hooks.onArmOrEndChanged?.();
      hooks.onTrackEnded?.(id);
    }
  };

  return {
    markEnded,
    setArmed(armed: boolean) {
      if (state$.value.armed === armed) return;
      state$.next({ ...state$.value, armed });
      hooks.onArmOrEndChanged?.();
    },
    setRecordingBytes(recordingBytes: number) {
      if (state$.value.recordingBytes !== recordingBytes) state$.next({ ...state$.value, recordingBytes });
    },
    dispose() {
      hooks.onDispose?.();
      stopStreamTracks(stream$.value);
    },
  };
}

export function createVisualTelemetry(width: number, height: number) {
  const telemetry$ = new BehaviorSubject<VisualLiveTelemetry>({ width, height, droppedFrames: 0 });
  const updateTelemetry = (w: number, h: number, droppedFrames: number) => {
    const prev = telemetry$.value;
    const nextW = w || prev.width;
    const nextH = h || prev.height;
    if (nextW !== prev.width || nextH !== prev.height || droppedFrames !== prev.droppedFrames) {
      telemetry$.next({ width: nextW, height: nextH, droppedFrames });
    }
  };
  return { telemetry$, updateTelemetry };
}
