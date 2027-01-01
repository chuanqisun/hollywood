import { createBakedVideoStream, type BakedStreamHandle } from "./baked-canvas";
import { resolveFileExtension, stripAudioCodecFromVideoMime } from "./capabilities";
import { buildArtifactFilename, buildSessionManifest, formatSessionTimestamp } from "./manifest";
import { patchSurfaceState } from "./surface-capture";
import { buildFfmpegFilter, computeTransformedDimensions } from "./transform";
import type {
  ArtifactKind,
  FileSystemDirectoryHandleLike,
  FileSystemFileHandleLike,
  FileSystemWritableFileStreamLike,
  PreviewTransform,
  RecordedArtifact,
  RecorderConfig,
  SessionManifest,
  SessionManifestFile,
  SessionManifestSurface,
  SurfaceEntry,
  TransformRecordMode,
} from "./types";

interface TrackRecorderJob {
  readonly kind: ArtifactKind;
  readonly filename: string;
  readonly recorder: MediaRecorder;
  readonly chunks: Blob[];
  readonly fileHandle: FileSystemFileHandleLike | null;
  readonly writable: FileSystemWritableFileStreamLike | null;
  readonly stopPromise: Promise<void>;
  writeChain: Promise<void>;
  totalBytes: number;
  actualMimeType: string;
  finalized: boolean;
}

interface SurfaceRecordingJob {
  readonly entry: SurfaceEntry;
  readonly bakedHandle: BakedStreamHandle | null;
  readonly tracks: readonly TrackRecorderJob[];
  readonly startTransform: PreviewTransform;
  readonly startTransformMode: TransformRecordMode;
  readonly startWidth: number;
  readonly startHeight: number;
  readonly startFrameRate: number | null;
  readonly startDroppedFrames: number;
  readonly startTotalFrames: number;
  endedEarly: boolean;
  stoppedAtMs: number | null;
  finalizePromise: Promise<RecordedArtifact[]> | null;
}

export interface StartSessionParams {
  readonly surfaces: readonly SurfaceEntry[];
  readonly config: RecorderConfig;
  readonly outputDirectory: FileSystemDirectoryHandleLike | null;
  readonly getVideoElement: (surfaceId: string) => HTMLVideoElement | null;
  readonly onAllSurfacesEnded: () => void;
  readonly onError: (message: string) => void;
}

export interface StopSessionResult {
  readonly artifacts: readonly RecordedArtifact[];
  readonly manifest: SessionManifest;
  readonly manifestSavedToDisk: boolean;
}

export interface RecordingEngine {
  start(params: StartSessionParams): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): Promise<StopSessionResult | null>;
  handleSurfaceEnded(surfaceId: string): Promise<void>;
  getElapsedMs(): number;
  isActive(): boolean;
}

export function createRecordingEngine(): RecordingEngine {
  let activeSession: {
    readonly sessionId: string;
    readonly sessionStamp: string;
    readonly startedAtIso: string;
    readonly startedAtPerf: number;
    readonly config: RecorderConfig;
    readonly outputDirectory: FileSystemDirectoryHandleLike | null;
    readonly jobs: SurfaceRecordingJob[];
    readonly onAllSurfacesEnded: () => void;
    readonly onError: (message: string) => void;
    pausedAtPerf: number | null;
    accumulatedPauseMs: number;
    stopping: boolean;
  } | null = null;

  const getElapsedMs = (): number => {
    if (!activeSession) return 0;
    const now = activeSession.pausedAtPerf ?? performance.now();
    return Math.max(0, now - activeSession.startedAtPerf - activeSession.accumulatedPauseMs);
  };

  const finalizeSurfaceJob = (job: SurfaceRecordingJob): Promise<RecordedArtifact[]> => {
    if (job.finalizePromise) return job.finalizePromise;

    const session = activeSession;
    const promise = (async (): Promise<RecordedArtifact[]> => {
      job.stoppedAtMs = job.stoppedAtMs ?? getElapsedMs();

      for (const trackJob of job.tracks) {
        if (trackJob.recorder.state !== "inactive") {
          try {
            trackJob.recorder.stop();
          } catch {
            // Ignore recorder already inactive.
          }
        }
      }

      await Promise.all(job.tracks.map((trackJob) => trackJob.stopPromise));
      job.bakedHandle?.stop();

      const state = job.entry.state$.value;
      if (state.status !== "ended") {
        patchSurfaceState(job.entry, { status: "live" });
      }

      const artifacts: RecordedArtifact[] = [];
      const createdAtIso = new Date().toISOString();
      const durationMs = Math.max(0, Math.round(job.stoppedAtMs));
      const droppedDelta = Math.max(0, state.droppedFrames - job.startDroppedFrames);
      const totalDelta = Math.max(0, state.totalFrames - job.startTotalFrames);

      const dims =
        job.startTransformMode === "baked"
          ? computeTransformedDimensions(job.startWidth, job.startHeight, job.startTransform)
          : { width: job.startWidth, height: job.startHeight };

      for (const trackJob of job.tracks) {
        await trackJob.writeChain;

        let blobUrl: string | null = null;
        let savedToDisk = false;
        let finalSize = trackJob.totalBytes;

        if (trackJob.writable && trackJob.fileHandle) {
          try {
            await trackJob.writable.close();
            savedToDisk = true;
            const diskFile = await trackJob.fileHandle.getFile();
            finalSize = diskFile.size || finalSize;
            blobUrl = URL.createObjectURL(diskFile);
          } catch (err) {
            session?.onError(`Disk finalize failed for ${trackJob.filename}: ${formatError(err)}`);
          }
        } else {
          const blob = new Blob(trackJob.chunks, { type: trackJob.actualMimeType || "application/octet-stream" });
          finalSize = blob.size;
          blobUrl = URL.createObjectURL(blob);
        }

        const isVideoTrack = trackJob.kind !== "audio";
        const ffmpegFilter = isVideoTrack && job.startTransformMode === "raw" ? buildFfmpegFilter(job.startTransform) : null;

        artifacts.push({
          id: `art-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          sessionId: session?.sessionId ?? "session",
          surfaceId: job.entry.id,
          surfaceLabel: state.label,
          displaySurface: state.displaySurface,
          kind: trackJob.kind,
          filename: trackJob.filename,
          mimeType: trackJob.actualMimeType,
          sizeBytes: finalSize,
          durationMs,
          width: isVideoTrack ? dims.width : 0,
          height: isVideoTrack ? dims.height : 0,
          frameRate: isVideoTrack ? job.startFrameRate : null,
          transform: { ...job.startTransform },
          transformMode: job.startTransformMode,
          ffmpegFilter,
          createdAtIso,
          blobUrl,
          savedToDisk,
          droppedFrames: isVideoTrack ? droppedDelta : 0,
          totalFrames: isVideoTrack ? totalDelta : 0,
          endedEarly: job.endedEarly,
        });
      }

      return artifacts;
    })();

    job.finalizePromise = promise;
    return promise;
  };

  return {
    async start(params: StartSessionParams): Promise<void> {
      if (activeSession) {
        throw new Error("A recording session is already in progress.");
      }

      const armedLiveSurfaces = params.surfaces.filter((surface) => surface.state$.value.armed && surface.state$.value.status !== "ended");
      if (armedLiveSurfaces.length === 0) {
        throw new Error("No armed live display surfaces to record.");
      }

      const nowDate = new Date();
      const sessionStamp = formatSessionTimestamp(nowDate);
      const sessionId = `rec-${sessionStamp}`;
      const startedAtIso = nowDate.toISOString();
      const jobs: SurfaceRecordingJob[] = [];

      try {
        for (let idx = 0; idx < armedLiveSurfaces.length; idx += 1) {
          const entry = armedLiveSurfaces[idx];
          const job = await createSurfaceRecordingJob({
            entry,
            surfaceIndex: idx,
            sessionStamp,
            config: params.config,
            outputDirectory: params.outputDirectory,
            videoElement: params.getVideoElement(entry.id),
            onError: params.onError,
          });
          jobs.push(job);
        }
      } catch (err) {
        for (const job of jobs) {
          job.bakedHandle?.stop();
          for (const trackJob of job.tracks) {
            if (trackJob.recorder.state !== "inactive") {
              try {
                trackJob.recorder.stop();
              } catch {
                // ignore
              }
            }
            if (trackJob.writable) {
              void trackJob.writable.close().catch(() => {});
            }
          }
          patchSurfaceState(job.entry, { status: job.entry.videoTrack.readyState === "ended" ? "ended" : "live" });
        }
        throw err;
      }

      activeSession = {
        sessionId,
        sessionStamp,
        startedAtIso,
        startedAtPerf: performance.now(),
        config: { ...params.config },
        outputDirectory: params.outputDirectory,
        jobs,
        onAllSurfacesEnded: params.onAllSurfacesEnded,
        onError: params.onError,
        pausedAtPerf: null,
        accumulatedPauseMs: 0,
        stopping: false,
      };

      for (const job of jobs) {
        patchSurfaceState(job.entry, {
          status: "recording",
          recordedVideoBytes: 0,
          recordedAudioBytes: 0,
          lastError: null,
        });
        for (const trackJob of job.tracks) {
          trackJob.recorder.start(params.config.timesliceMs);
        }
      }
    },

    pause(): void {
      if (!activeSession || activeSession.pausedAtPerf !== null) return;
      activeSession.pausedAtPerf = performance.now();
      for (const job of activeSession.jobs) {
        if (job.finalizePromise) continue;
        for (const trackJob of job.tracks) {
          if (trackJob.recorder.state === "recording") {
            try {
              trackJob.recorder.pause();
            } catch {
              // ignore unsupported pause
            }
          }
        }
        if (job.entry.state$.value.status === "recording") {
          patchSurfaceState(job.entry, { status: "paused" });
        }
      }
    },

    resume(): void {
      if (!activeSession || activeSession.pausedAtPerf === null) return;
      activeSession.accumulatedPauseMs += performance.now() - activeSession.pausedAtPerf;
      activeSession.pausedAtPerf = null;
      for (const job of activeSession.jobs) {
        if (job.finalizePromise) continue;
        for (const trackJob of job.tracks) {
          if (trackJob.recorder.state === "paused") {
            try {
              trackJob.recorder.resume();
            } catch {
              // ignore unsupported resume
            }
          }
        }
        if (job.entry.state$.value.status === "paused") {
          patchSurfaceState(job.entry, { status: "recording" });
        }
      }
    },

    async handleSurfaceEnded(surfaceId: string): Promise<void> {
      const session = activeSession;
      if (!session || session.stopping) return;

      const job = session.jobs.find((item) => item.entry.id === surfaceId);
      if (!job || job.finalizePromise) return;

      job.endedEarly = true;
      await finalizeSurfaceJob(job);

      const allEnded = session.jobs.every((item) => item.finalizePromise !== null);
      if (allEnded && !session.stopping) {
        session.onAllSurfacesEnded();
      }
    },

    async stop(): Promise<StopSessionResult | null> {
      const session = activeSession;
      if (!session || session.stopping) return null;
      session.stopping = true;

      const durationMs = getElapsedMs();
      const stoppedAtIso = new Date().toISOString();

      const artifactGroups = await Promise.all(session.jobs.map((job) => finalizeSurfaceJob(job)));
      const artifacts = artifactGroups.flat();

      const manifestSurfaces: SessionManifestSurface[] = session.jobs.map((job) => {
        const state = job.entry.state$.value;
        const dims =
          job.startTransformMode === "baked"
            ? computeTransformedDimensions(job.startWidth, job.startHeight, job.startTransform)
            : { width: job.startWidth, height: job.startHeight };
        return {
          surfaceId: job.entry.id,
          label: state.label,
          displaySurface: state.displaySurface,
          width: dims.width,
          height: dims.height,
          frameRate: job.startFrameRate,
          hasAudio: state.hasAudio,
          audioMode: state.audioMode,
          contentHint: state.contentHint,
          transform: { ...job.startTransform },
          transformMode: job.startTransformMode,
          ffmpegFilter: job.startTransformMode === "raw" ? buildFfmpegFilter(job.startTransform) : null,
          droppedFrames: Math.max(0, state.droppedFrames - job.startDroppedFrames),
          totalFrames: Math.max(0, state.totalFrames - job.startTotalFrames),
          endedEarly: job.endedEarly,
        };
      });

      const manifestFiles: SessionManifestFile[] = artifacts.map((artifact) => ({
        filename: artifact.filename,
        surfaceId: artifact.surfaceId,
        surfaceLabel: artifact.surfaceLabel,
        kind: artifact.kind,
        mimeType: artifact.mimeType,
        sizeBytes: artifact.sizeBytes,
        durationMs: artifact.durationMs,
        savedToDisk: artifact.savedToDisk,
        transformMode: artifact.transformMode,
        ffmpegFilter: artifact.ffmpegFilter,
      }));

      const manifest = buildSessionManifest({
        sessionId: session.sessionId,
        startedAtIso: session.startedAtIso,
        stoppedAtIso,
        durationMs,
        recorderConfig: session.config,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
        surfaces: manifestSurfaces,
        files: manifestFiles,
      });

      let manifestSavedToDisk = false;
      if (session.outputDirectory) {
        try {
          const manifestFileName = `${session.sessionStamp}_session-manifest.json`;
          const handle = await session.outputDirectory.getFileHandle(manifestFileName, { create: true });
          const writable = await handle.createWritable();
          await writable.write(JSON.stringify(manifest, null, 2));
          await writable.close();
          manifestSavedToDisk = true;
        } catch (err) {
          session.onError(`Could not write session-manifest.json to folder: ${formatError(err)}`);
        }
      }

      activeSession = null;
      return { artifacts, manifest, manifestSavedToDisk };
    },

    getElapsedMs,

    isActive(): boolean {
      return activeSession !== null;
    },
  };
}

async function createSurfaceRecordingJob(params: {
  readonly entry: SurfaceEntry;
  readonly surfaceIndex: number;
  readonly sessionStamp: string;
  readonly config: RecorderConfig;
  readonly outputDirectory: FileSystemDirectoryHandleLike | null;
  readonly videoElement: HTMLVideoElement | null;
  readonly onError: (message: string) => void;
}): Promise<SurfaceRecordingJob> {
  const { entry, surfaceIndex, sessionStamp, config, outputDirectory, videoElement, onError } = params;
  const state = entry.state$.value;

  let bakedHandle: BakedStreamHandle | null = null;
  let videoTrackToRecord: MediaStreamTrack = entry.videoTrack;

  if (state.transformMode === "baked") {
    if (!videoElement) {
      throw new Error(`Preview video element unavailable for baked recording of "${state.label}".`);
    }
    bakedHandle = createBakedVideoStream(videoElement, () => entry.state$.value.transform, state.frameRate ?? 30);
    videoTrackToRecord = bakedHandle.videoTrack;
  }

  const audioTrack = entry.audioTrack && entry.audioTrack.readyState !== "ended" ? entry.audioTrack : null;
  const effectiveAudioMode = audioTrack ? state.audioMode : "video-only";

  const isTypeSupported =
    typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : undefined;

  const tracks: TrackRecorderJob[] = [];

  if (effectiveAudioMode === "muxed" && audioTrack) {
    const stream = new MediaStream([videoTrackToRecord, audioTrack]);
    tracks.push(
      await createTrackRecorderJob({
        entry,
        stream,
        kind: "muxed",
        surfaceIndex,
        sessionStamp,
        mimeType: config.videoMimeType,
        videoBitsPerSecond: config.videoBitsPerSecond,
        outputDirectory,
        onError,
      }),
    );
  } else if (effectiveAudioMode === "split" && audioTrack) {
    const videoOnlyMime = stripAudioCodecFromVideoMime(config.videoMimeType, isTypeSupported);
    const videoStream = new MediaStream([videoTrackToRecord]);
    const audioStream = new MediaStream([audioTrack]);
    tracks.push(
      await createTrackRecorderJob({
        entry,
        stream: videoStream,
        kind: "video",
        surfaceIndex,
        sessionStamp,
        mimeType: videoOnlyMime,
        videoBitsPerSecond: config.videoBitsPerSecond,
        outputDirectory,
        onError,
      }),
    );
    tracks.push(
      await createTrackRecorderJob({
        entry,
        stream: audioStream,
        kind: "audio",
        surfaceIndex,
        sessionStamp,
        mimeType: config.audioMimeType,
        videoBitsPerSecond: undefined,
        outputDirectory,
        onError,
      }),
    );
  } else {
    const videoOnlyMime = stripAudioCodecFromVideoMime(config.videoMimeType, isTypeSupported);
    const videoStream = new MediaStream([videoTrackToRecord]);
    tracks.push(
      await createTrackRecorderJob({
        entry,
        stream: videoStream,
        kind: "video",
        surfaceIndex,
        sessionStamp,
        mimeType: videoOnlyMime,
        videoBitsPerSecond: config.videoBitsPerSecond,
        outputDirectory,
        onError,
      }),
    );
  }

  return {
    entry,
    bakedHandle,
    tracks,
    startTransform: { ...state.transform },
    startTransformMode: state.transformMode,
    startWidth: state.width,
    startHeight: state.height,
    startFrameRate: state.frameRate,
    startDroppedFrames: state.droppedFrames,
    startTotalFrames: state.totalFrames,
    endedEarly: false,
    stoppedAtMs: null,
    finalizePromise: null,
  };
}

async function createTrackRecorderJob(params: {
  readonly entry: SurfaceEntry;
  readonly stream: MediaStream;
  readonly kind: ArtifactKind;
  readonly surfaceIndex: number;
  readonly sessionStamp: string;
  readonly mimeType: string;
  readonly videoBitsPerSecond: number | undefined;
  readonly outputDirectory: FileSystemDirectoryHandleLike | null;
  readonly onError: (message: string) => void;
}): Promise<TrackRecorderJob> {
  const { entry, stream, kind, surfaceIndex, sessionStamp, mimeType, videoBitsPerSecond, outputDirectory, onError } = params;

  const recorderOptions: MediaRecorderOptions = {};
  if (mimeType && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mimeType)) {
    recorderOptions.mimeType = mimeType;
  }
  if (videoBitsPerSecond && kind !== "audio") {
    recorderOptions.videoBitsPerSecond = videoBitsPerSecond;
  }

  const recorder = new MediaRecorder(stream, recorderOptions);
  const actualMimeType = recorder.mimeType || mimeType || (kind === "audio" ? "audio/webm" : "video/webm");
  const extension = resolveFileExtension(actualMimeType, kind);
  const filename = buildArtifactFilename({
    sessionStamp,
    surfaceLabel: entry.state$.value.label,
    surfaceIndex,
    kind,
    extension,
  });

  let fileHandle: FileSystemFileHandleLike | null = null;
  let writable: FileSystemWritableFileStreamLike | null = null;
  if (outputDirectory) {
    fileHandle = await outputDirectory.getFileHandle(filename, { create: true });
    writable = await fileHandle.createWritable();
  }

  const chunks: Blob[] = [];
  let resolveStop!: () => void;
  const stopPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });

  const job: TrackRecorderJob = {
    kind,
    filename,
    recorder,
    chunks,
    fileHandle,
    writable,
    stopPromise,
    writeChain: Promise.resolve(),
    totalBytes: 0,
    actualMimeType,
    finalized: false,
  };

  recorder.ondataavailable = (event: BlobEvent) => {
    if (!event.data || event.data.size === 0) return;
    if (event.data.type && !job.actualMimeType) {
      job.actualMimeType = event.data.type;
    }
    job.totalBytes += event.data.size;

    if (kind === "audio") {
      patchSurfaceState(entry, { recordedAudioBytes: job.totalBytes });
    } else {
      patchSurfaceState(entry, { recordedVideoBytes: job.totalBytes });
    }

    if (job.writable) {
      const data = event.data;
      job.writeChain = job.writeChain
        .then(() => job.writable!.write(data))
        .catch((err) => {
          onError(`Disk write error (${filename}): ${formatError(err)}`);
        });
    } else {
      job.chunks.push(event.data);
    }
  };

  recorder.onerror = (event: Event) => {
    const errEvent = event as Event & { error?: DOMException };
    const message = errEvent.error?.message || "MediaRecorder error";
    patchSurfaceState(entry, { lastError: `${kind} recorder error: ${message}` });
    onError(`${entry.state$.value.label} (${kind}): ${message}`);
  };

  recorder.onstop = () => {
    job.finalized = true;
    resolveStop();
  };

  return job;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
