import { stripAudioCodecFromMime } from "./capabilities";
import { buildSessionManifest, buildStemFilename, createSessionStamp } from "./manifest";
import { buildFfmpegFilter } from "./transform";
import type {
  AudioRecordEngine,
  DirectoryHandleLike,
  DirectoryWritableLike,
  RecordedStem,
  RecordedTake,
  RecordingConfig,
  SourceEntry,
  SourceKind,
  TransformRecordMode,
  VideoTransform,
} from "./types";

export interface PlannedStemJob {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceKind: SourceKind;
  readonly sourceLabel: string;
  readonly trackKind: "video" | "audio" | "muxed";
  readonly engine: "media-recorder" | "wav-16" | "wav-32f";
  readonly filename: string;
  readonly mimeType: string;
  readonly bitsPerSecond: number;
  readonly transform?: VideoTransform;
  readonly transformMode?: TransformRecordMode;
  readonly ffmpegFilter?: string | null;
  readonly width?: number;
  readonly height?: number;
  readonly sampleRate?: number;
  readonly channelCount?: number;
  readonly recordProcessedGain?: boolean;
}

export interface StemRecorderFinishResult {
  readonly blob: Blob | null;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly sampleRate?: number;
  readonly channelCount?: number;
}

export interface StemRecorderInstance {
  start(timesliceMs: number): void;
  pause(): void;
  resume(): void;
  stop(): Promise<StemRecorderFinishResult>;
}

export interface StemRecorderCallbacks {
  readonly onChunk: (chunk: Blob) => void;
  readonly onProgressBytes: (bytes: number) => void;
}

export interface StemRecorderFactory {
  create(entry: SourceEntry, job: PlannedStemJob, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance>;
}

export interface ParallelRecorderDeps {
  readonly factory: StemRecorderFactory;
  readonly createObjectUrl?: (blob: Blob) => string;
  readonly now?: () => number;
  readonly isMimeSupported?: (mimeType: string) => boolean;
  readonly onProgress?: (summary: {
    readonly totalBytes: number;
    readonly perSourceBytes: ReadonlyMap<string, number>;
    readonly activeStemCount: number;
  }) => void;
}

export interface ParallelRecorderController {
  start(
    entries: readonly SourceEntry[],
    config: RecordingConfig,
    folder: DirectoryHandleLike | null,
  ): Promise<{ readonly sessionId: string; readonly stemCount: number }>;
  pause(): void;
  resume(): void;
  finishSourceEarly(sourceId: string): Promise<void>;
  stop(): Promise<RecordedTake | null>;
  getElapsedMs(): number;
  isActive(): boolean;
}

interface ActiveJobRuntime {
  readonly job: PlannedStemJob;
  readonly recorder: StemRecorderInstance;
  readonly writable: DirectoryWritableLike | null;
  writeChain: Promise<void>;
  readonly chunks: Blob[];
  bytes: number;
  startedAtMs: number;
  finished: boolean;
  result: RecordedStem | null;
}

export function planParallelStemJobs(
  entries: readonly SourceEntry[],
  config: RecordingConfig,
  sessionId: string,
  isMimeSupported?: (mime: string) => boolean,
): readonly PlannedStemJob[] {
  const jobs: PlannedStemJob[] = [];
  const usedNames = new Set<string>();

  const uniqueFilename = (baseLabel: string, trackKind: "video" | "audio" | "muxed", mimeType: string, suffix?: string): string => {
    let candidate = buildStemFilename(sessionId, baseLabel, trackKind, mimeType, suffix);
    let n = 2;
    while (usedNames.has(candidate)) {
      const nextSuffix = suffix ? `${suffix}-${n}` : String(n);
      candidate = buildStemFilename(sessionId, baseLabel, trackKind, mimeType, nextSuffix);
      n += 1;
    }
    usedNames.add(candidate);
    return candidate;
  };

  for (const entry of entries) {
    const state = entry.state$.value;
    if (!state.armed || state.ended) continue;

    if (state.kind === "camera") {
      const videoMime = stripAudioCodecFromMime(config.videoMimeType, isMimeSupported);
      const ffmpegFilter = state.transformMode === "raw" ? buildFfmpegFilter(state.transform) : null;
      jobs.push({
        id: `${sessionId}-${state.id}-video`,
        sourceId: state.id,
        sourceKind: "camera",
        sourceLabel: state.label,
        trackKind: "video",
        engine: "media-recorder",
        filename: uniqueFilename(state.label, "video", videoMime),
        mimeType: videoMime || "video/webm",
        bitsPerSecond: config.videoBitsPerSecond,
        transform: state.transform,
        transformMode: state.transformMode,
        ffmpegFilter,
        width: state.width || undefined,
        height: state.height || undefined,
      });
      continue;
    }

    if (state.kind === "screen") {
      const hasAudio = state.hasAudioTrack && entry.stream.getAudioTracks().length > 0;
      const ffmpegFilter = state.transformMode === "raw" ? buildFfmpegFilter(state.transform) : null;

      if (hasAudio && state.audioMode === "muxed") {
        const mime = config.videoMimeType || "video/webm";
        jobs.push({
          id: `${sessionId}-${state.id}-muxed`,
          sourceId: state.id,
          sourceKind: "screen",
          sourceLabel: state.label,
          trackKind: "muxed",
          engine: "media-recorder",
          filename: uniqueFilename(state.label, "muxed", mime),
          mimeType: mime,
          bitsPerSecond: config.videoBitsPerSecond,
          transform: state.transform,
          transformMode: state.transformMode,
          ffmpegFilter,
          width: state.width || undefined,
          height: state.height || undefined,
        });
      } else {
        const videoMime = stripAudioCodecFromMime(config.videoMimeType, isMimeSupported);
        jobs.push({
          id: `${sessionId}-${state.id}-video`,
          sourceId: state.id,
          sourceKind: "screen",
          sourceLabel: state.label,
          trackKind: "video",
          engine: "media-recorder",
          filename: uniqueFilename(state.label, "video", videoMime, hasAudio && state.audioMode === "split" ? "video" : undefined),
          mimeType: videoMime || "video/webm",
          bitsPerSecond: config.videoBitsPerSecond,
          transform: state.transform,
          transformMode: state.transformMode,
          ffmpegFilter,
          width: state.width || undefined,
          height: state.height || undefined,
        });

        if (hasAudio && state.audioMode === "split") {
          const audioEngine: AudioRecordEngine = config.audioEngine;
          const audioMime = audioEngine === "media-recorder" ? config.audioMimeType || "audio/webm" : "audio/wav";
          jobs.push({
            id: `${sessionId}-${state.id}-audio`,
            sourceId: state.id,
            sourceKind: "screen",
            sourceLabel: state.label,
            trackKind: "audio",
            engine: audioEngine,
            filename: uniqueFilename(state.label, "audio", audioMime, "audio"),
            mimeType: audioMime,
            bitsPerSecond: config.audioBitsPerSecond,
          });
        }
      }
      continue;
    }

    // Audio sources: mic or system-audio
    const audioEngine: AudioRecordEngine = config.audioEngine;
    const audioMime = audioEngine === "media-recorder" ? config.audioMimeType || "audio/webm" : "audio/wav";
    jobs.push({
      id: `${sessionId}-${state.id}-audio`,
      sourceId: state.id,
      sourceKind: state.kind,
      sourceLabel: state.label,
      trackKind: "audio",
      engine: audioEngine,
      filename: uniqueFilename(state.label, "audio", audioMime),
      mimeType: audioMime,
      bitsPerSecond: config.audioBitsPerSecond,
      sampleRate: state.sampleRate || undefined,
      channelCount: state.channelCount || undefined,
      recordProcessedGain: state.recordProcessedGain,
    });
  }

  return jobs;
}

export function createParallelRecorder(deps: ParallelRecorderDeps): ParallelRecorderController {
  const now = deps.now ?? (() => Date.now());
  const createUrl = deps.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));

  let activeJobs: ActiveJobRuntime[] = [];
  let activeSessionId: string | null = null;
  let activeFolder: DirectoryHandleLike | null = null;
  let startedAtMs = 0;
  let startedAtIso = "";
  let pausedAtMs: number | null = null;
  let accumulatedPausedMs = 0;

  const getElapsedMs = (): number => {
    if (startedAtMs === 0) return 0;
    const ref = pausedAtMs ?? now();
    return Math.max(0, ref - startedAtMs - accumulatedPausedMs);
  };

  const emitProgress = (): void => {
    if (!deps.onProgress) return;
    const perSourceBytes = new Map<string, number>();
    let totalBytes = 0;
    let activeStemCount = 0;
    for (const rt of activeJobs) {
      totalBytes += rt.bytes;
      perSourceBytes.set(rt.job.sourceId, (perSourceBytes.get(rt.job.sourceId) ?? 0) + rt.bytes);
      if (!rt.finished) activeStemCount += 1;
    }
    deps.onProgress({ totalBytes, perSourceBytes, activeStemCount });
  };

  const finalizeRuntime = async (rt: ActiveJobRuntime): Promise<RecordedStem> => {
    if (rt.finished && rt.result) return rt.result;
    rt.finished = true;

    const finish = await rt.recorder.stop();
    const durationMs = Math.max(0, getElapsedMs());

    // For WAV engines (which emit one complete Blob on stop), write that final blob if streaming to folder
    if (rt.writable) {
      if (finish.blob && rt.job.engine !== "media-recorder") {
        rt.writeChain = rt.writeChain.then(() => rt.writable!.write(finish.blob!));
      }
      await rt.writeChain;
      await rt.writable.close();
    }

    const finalMime = finish.mimeType || rt.job.mimeType;
    let finalBlob: Blob | null = finish.blob;
    if (!finalBlob && rt.chunks.length > 0) {
      finalBlob = new Blob(rt.chunks, { type: finalMime });
    }

    const sizeBytes = finish.sizeBytes > 0 ? finish.sizeBytes : (finalBlob?.size ?? rt.bytes);
    rt.bytes = sizeBytes;

    const stem: RecordedStem = {
      id: rt.job.id,
      sessionId: activeSessionId ?? "",
      sourceId: rt.job.sourceId,
      sourceKind: rt.job.sourceKind,
      sourceLabel: rt.job.sourceLabel,
      trackKind: rt.job.trackKind,
      filename: rt.job.filename,
      mimeType: finalMime,
      sizeBytes,
      durationMs,
      savedToDisk: Boolean(rt.writable),
      objectUrl: finalBlob ? createUrl(finalBlob) : null,
      transform: rt.job.transform,
      transformMode: rt.job.transformMode,
      ffmpegFilter: rt.job.ffmpegFilter,
      width: rt.job.width,
      height: rt.job.height,
      sampleRate: finish.sampleRate ?? rt.job.sampleRate,
      channelCount: finish.channelCount ?? rt.job.channelCount,
    };
    rt.result = stem;
    emitProgress();
    return stem;
  };

  const start = async (
    entries: readonly SourceEntry[],
    config: RecordingConfig,
    folder: DirectoryHandleLike | null,
  ): Promise<{ readonly sessionId: string; readonly stemCount: number }> => {
    if (activeJobs.length > 0) {
      throw new Error("Recording session already active.");
    }

    const startTime = now();
    const sessionId = createSessionStamp(new Date(startTime));
    const planned = planParallelStemJobs(entries, config, sessionId, deps.isMimeSupported);
    if (planned.length === 0) {
      throw new Error("No armed sources available to record.");
    }

    const entryMap = new Map(entries.map((e) => [e.id, e]));
    const runtimes: ActiveJobRuntime[] = [];

    try {
      for (const job of planned) {
        const entry = entryMap.get(job.sourceId);
        if (!entry) continue;

        let writable: DirectoryWritableLike | null = null;
        if (folder) {
          const handle = await folder.getFileHandle(job.filename, { create: true });
          writable = await handle.createWritable();
        }

        const rt: ActiveJobRuntime = {
          job,
          recorder: null as unknown as StemRecorderInstance,
          writable,
          writeChain: Promise.resolve(),
          chunks: [],
          bytes: 0,
          startedAtMs: startTime,
          finished: false,
          result: null,
        };

        const recorder = await deps.factory.create(entry, job, {
          onChunk: (chunk) => {
            if (chunk.size <= 0) return;
            rt.bytes += chunk.size;
            if (rt.writable) {
              rt.writeChain = rt.writeChain.then(() => rt.writable!.write(chunk));
            } else {
              rt.chunks.push(chunk);
            }
            emitProgress();
          },
          onProgressBytes: (bytes) => {
            rt.bytes = bytes;
            emitProgress();
          },
        });

        (rt as { recorder: StemRecorderInstance }).recorder = recorder;
        runtimes.push(rt);
      }
    } catch (err) {
      // Clean up any partially created writables or recorders
      for (const rt of runtimes) {
        try {
          if (rt.recorder) await rt.recorder.stop();
        } catch {
          // ignore
        }
        try {
          if (rt.writable) await rt.writable.close();
        } catch {
          // ignore
        }
      }
      throw err;
    }

    activeJobs = runtimes;
    activeSessionId = sessionId;
    activeFolder = folder;
    startedAtMs = startTime;
    startedAtIso = new Date(startTime).toISOString();
    pausedAtMs = null;
    accumulatedPausedMs = 0;

    // Trigger all recorders together in parallel
    for (const rt of activeJobs) {
      rt.recorder.start(config.timesliceMs);
    }

    emitProgress();
    return { sessionId, stemCount: activeJobs.length };
  };

  const pause = (): void => {
    if (activeJobs.length === 0 || pausedAtMs !== null) return;
    pausedAtMs = now();
    for (const rt of activeJobs) {
      if (!rt.finished) rt.recorder.pause();
    }
  };

  const resume = (): void => {
    if (activeJobs.length === 0 || pausedAtMs === null) return;
    accumulatedPausedMs += Math.max(0, now() - pausedAtMs);
    pausedAtMs = null;
    for (const rt of activeJobs) {
      if (!rt.finished) rt.recorder.resume();
    }
  };

  const finishSourceEarly = async (sourceId: string): Promise<void> => {
    const matching = activeJobs.filter((rt) => rt.job.sourceId === sourceId && !rt.finished);
    await Promise.all(matching.map((rt) => finalizeRuntime(rt)));
  };

  const stop = async (): Promise<RecordedTake | null> => {
    if (activeJobs.length === 0 || !activeSessionId) return null;

    if (pausedAtMs !== null) {
      accumulatedPausedMs += Math.max(0, now() - pausedAtMs);
      pausedAtMs = null;
    }

    const durationMs = getElapsedMs();
    const endedAtIso = new Date(now()).toISOString();
    const sessionId = activeSessionId;
    const folder = activeFolder;
    const jobsToFinalize = activeJobs;

    const stems = await Promise.all(jobsToFinalize.map((rt) => finalizeRuntime(rt)));
    const manifest = buildSessionManifest({
      sessionId,
      startedAtIso,
      endedAtIso,
      durationMs,
      stems,
    });
    const manifestJson = JSON.stringify(manifest, null, 2);

    if (folder) {
      try {
        const fileHandle = await folder.getFileHandle(`${sessionId}_session-manifest.json`, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(manifestJson);
        await writable.close();
      } catch {
        // Non-fatal: user still gets in-app manifest download
      }
    }

    activeJobs = [];
    activeSessionId = null;
    activeFolder = null;
    startedAtMs = 0;
    startedAtIso = "";
    pausedAtMs = null;
    accumulatedPausedMs = 0;

    return {
      sessionId,
      startedAtIso,
      endedAtIso,
      durationMs,
      outputFolderName: folder?.name ?? null,
      stems,
      manifestJson,
    };
  };

  return {
    start,
    pause,
    resume,
    finishSourceEarly,
    stop,
    getElapsedMs,
    isActive: () => activeJobs.length > 0,
  };
}
