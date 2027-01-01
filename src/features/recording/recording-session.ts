import { BehaviorSubject, EMPTY, distinctUntilChanged, interval, map, switchMap, tap, type Observable } from "rxjs";
import { formatError } from "../../shared/format";
import type { VideoTransform } from "../../shared/media-types";
import type { NotificationBus } from "../notifications/notification-bus";
import type { OutputsController } from "../outputs/outputs-controller";
import type { SourceHandle } from "../sources/types";
import { createParallelRecorder, type StemRecorderFactory } from "./parallel-recorder";

export type TransportStatus = "idle" | "recording" | "paused" | "stopping";

export interface TransportState {
  readonly status: TransportStatus;
  readonly sessionId: string | null;
  readonly elapsedMs: number;
  readonly totalBytes: number;
  readonly activeStemCount: number;
}

export const INITIAL_TRANSPORT_STATE: TransportState = {
  status: "idle",
  sessionId: null,
  elapsedMs: 0,
  totalBytes: 0,
  activeStemCount: 0,
};

const DEFAULT_TIMESLICE_MS = 1000;

export interface RecordingSession {
  readonly transport$: BehaviorSubject<TransportState>;
  readonly isRecordingOrPaused$: Observable<boolean>;
  readonly timerEffect$: Observable<unknown>;
  isActive(): boolean;
  toggleRecord(sources: readonly SourceHandle[]): Promise<void>;
  togglePause(): void;
  finishSourceEarly(sourceId: string): Promise<void>;
}

export function createRecordingSession(deps: {
  readonly factory: StemRecorderFactory;
  readonly outputs: OutputsController;
  readonly notifications: NotificationBus;
  readonly getSources: () => readonly SourceHandle[];
  readonly isMimeSupported?: (mime: string) => boolean;
  readonly captureVideoBlobThumbnail?: (blob: Blob, transform?: VideoTransform | null) => Promise<string | null>;
}): RecordingSession {
  const transport$ = new BehaviorSubject<TransportState>(INITIAL_TRANSPORT_STATE);

  const isRecordingOrPaused$ = transport$.pipe(
    map((t) => t.status === "recording" || t.status === "paused"),
    distinctUntilChanged(),
  );

  const patchTransport = (patch: Partial<TransportState>) => transport$.next({ ...transport$.value, ...patch });

  const recorder = createParallelRecorder({
    factory: deps.factory,
    isMimeSupported: deps.isMimeSupported ?? ((mime) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime)),
    captureVideoBlobThumbnail: deps.captureVideoBlobThumbnail,
    onProgress: ({ totalBytes, perSourceBytes, activeStemCount }) => {
      patchTransport({ totalBytes, activeStemCount });
      for (const source of deps.getSources()) {
        const bytes = perSourceBytes.get(source.id);
        if (bytes !== undefined) source.setRecordingBytes(bytes);
      }
    },
  });

  const timerEffect$ = transport$.pipe(
    map((t) => t.status === "recording"),
    distinctUntilChanged(),
    switchMap((recording) => (recording ? interval(250) : EMPTY)),
    tap(() => patchTransport({ elapsedMs: recorder.getElapsedMs() })),
  );

  const toggleRecord = async (sources: readonly SourceHandle[]): Promise<void> => {
    const status = transport$.value.status;
    if (status === "stopping") return;

    if (status === "idle") {
      try {
        for (const source of sources) source.setRecordingBytes(0);
        const vault = await deps.outputs.getVault();
        const started = await recorder.start(sources, { timesliceMs: DEFAULT_TIMESLICE_MS, vault });
        patchTransport({
          status: "recording",
          sessionId: started.sessionId,
          elapsedMs: 0,
          totalBytes: 0,
          activeStemCount: started.stemCount,
        });
        deps.notifications.info(`Recording started (${started.stemCount} track${started.stemCount === 1 ? "" : "s"})`);
      } catch (err) {
        deps.notifications.error(`Failed to start recording: ${formatError(err)}`);
      }
      return;
    }

    patchTransport({ status: "stopping" });
    try {
      const take = await recorder.stop();
      if (take) {
        await deps.outputs.addTake(take);
        deps.notifications.info(`Saved ${take.stems.length} track${take.stems.length === 1 ? "" : "s"}.`);
      }
    } catch (err) {
      deps.notifications.error(`Stop recording failed: ${formatError(err)}`);
    } finally {
      transport$.next(INITIAL_TRANSPORT_STATE);
      for (const source of deps.getSources()) source.setRecordingBytes(0);
    }
  };

  const togglePause = (): void => {
    const status = transport$.value.status;
    if (status === "recording") {
      recorder.pause();
      patchTransport({ status: "paused", elapsedMs: recorder.getElapsedMs() });
    } else if (status === "paused") {
      recorder.resume();
      patchTransport({ status: "recording", elapsedMs: recorder.getElapsedMs() });
    }
  };

  const finishSourceEarly = async (sourceId: string): Promise<void> => {
    if (recorder.isActive()) {
      await recorder.finishSourceEarly(sourceId);
    }
  };

  return {
    transport$,
    isRecordingOrPaused$,
    timerEffect$,
    isActive: () => recorder.isActive(),
    toggleRecord,
    togglePause,
    finishSourceEarly,
  };
}
