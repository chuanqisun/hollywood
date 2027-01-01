import { stripAudioCodecFromMime } from "./capabilities";
import { buildSessionManifest, buildStemFilename, createSessionStamp } from "./manifest";
import { createMemoryVaultStorage } from "./output-feed";
import { buildFfmpegFilter } from "./transform";
import type {
  AudioRecordEngine,
  RecordedStem,
  RecordedTake,
  SourceEntry,
  SourceKind,
  TransformRecordMode,
  VaultStorage,
  VaultWritable,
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
  readonly headerPatch?: Uint8Array;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly sampleRate?: number;
  readonly channelCount?: number;
  readonly thumbnailDataUrl?: string | null;
  readonly waveformPeaks?: readonly number[];
}

export interface StemRecorderInstance {
  start(timesliceMs: number): void;
  pause(): void;
  resume(): void;
  stop(): Promise<StemRecorderFinishResult>;
}

export interface StemRecorderCallbacks {
  readonly onChunk: (chunk: Blob | Uint8Array) => void;
  readonly onProgressBytes: (bytes: number) => void;
}

export interface StemRecorderFactory {
  create(entry: SourceEntry, job: PlannedStemJob, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance>;
}

export interface ParallelRecorderDeps {
  readonly factory: StemRecorderFactory;
  readonly now?: () => number;
  readonly isMimeSupported?: (mimeType: string) => boolean;
  readonly captureVideoBlobThumbnail?: (blob: Blob, transform?: VideoTransform | null) => Promise<string | null>;
  readonly onProgress?: (summary: {
    readonly totalBytes: number;
    readonly perSourceBytes: ReadonlyMap<string, number>;
    readonly activeStemCount: number;
  }) => void;
}

export interface ParallelRecorderController {
  start(
    entries: readonly SourceEntry[],
    options: { readonly timesliceMs: number; readonly vault?: VaultStorage },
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
  readonly opfsPath: string;
  readonly recorder: StemRecorderInstance;
  readonly writable: VaultWritable;
  writeChain: Promise<void>;
  bytes: number;
  startedAtMs: number;
  finished: boolean;
  result: RecordedStem | null;
}

export function planParallelStemJobs(
  entries: readonly SourceEntry[],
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
      const videoMime = stripAudioCodecFromMime(state.videoMimeType, isMimeSupported);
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
        bitsPerSecond: state.videoBitsPerSecond,
        transform: state.transform,
        transformMode: state.transformMode,
        ffmpegFilter,
        width: state.width || undefined,
        height: state.height || undefined,
      });
      continue;
    }

    if (state.kind === "screen") {
      const videoMime = stripAudioCodecFromMime(state.videoMimeType, isMimeSupported);
      const ffmpegFilter = state.transformMode === "raw" ? buildFfmpegFilter(state.transform) : null;
      jobs.push({
        id: `${sessionId}-${state.id}-video`,
        sourceId: state.id,
        sourceKind: "screen",
        sourceLabel: state.label,
        trackKind: "video",
        engine: "media-recorder",
        filename: uniqueFilename(state.label, "video", videoMime),
        mimeType: videoMime || "video/webm",
        bitsPerSecond: state.videoBitsPerSecond,
        transform: state.transform,
        transformMode: state.transformMode,
        ffmpegFilter,
        width: state.width || undefined,
        height: state.height || undefined,
      });
      continue;
    }

    // Audio sources: mic or system-audio (uses each source's own audioEngine / codec / bitrate)
    const audioEngine: AudioRecordEngine = state.audioEngine;
    const audioMime = audioEngine === "media-recorder" ? state.audioMimeType || "audio/webm" : "audio/wav";
    jobs.push({
      id: `${sessionId}-${state.id}-audio`,
      sourceId: state.id,
      sourceKind: state.kind,
      sourceLabel: state.label,
      trackKind: "audio",
      engine: audioEngine,
      filename: uniqueFilename(state.label, "audio", audioMime),
      mimeType: audioMime,
      bitsPerSecond: state.audioBitsPerSecond,
      sampleRate: state.sampleRate || undefined,
      channelCount: state.channelCount || undefined,
      recordProcessedGain: state.recordProcessedGain,
    });
  }

  return jobs;
}

export function createParallelRecorder(deps: ParallelRecorderDeps): ParallelRecorderController {
  const now = deps.now ?? (() => Date.now());

  let activeJobs: ActiveJobRuntime[] = [];
  let activeSessionId: string | null = null;
  let activeVault: VaultStorage | null = null;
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

    if (finish.headerPatch) {
      const header = finish.headerPatch;
      rt.writeChain = rt.writeChain.then(() => rt.writable.write({ type: "write", position: 0, data: header }));
    } else if (finish.blob) {
      const blob = finish.blob;
      rt.writeChain = rt.writeChain.then(() => rt.writable.write(blob));
    }
    await rt.writeChain;
    await rt.writable.close();

    const finalMime = finish.mimeType || rt.job.mimeType;
    const sizeBytes = finish.sizeBytes > 0 ? finish.sizeBytes : rt.bytes;
    rt.bytes = sizeBytes;

    let thumbnailDataUrl: string | null = finish.thumbnailDataUrl ?? null;
    if (!thumbnailDataUrl && rt.job.trackKind !== "audio" && deps.captureVideoBlobThumbnail && activeVault) {
      try {
        const storedBlob = await activeVault.readBlob(rt.opfsPath, finalMime);
        if (storedBlob) {
          const thumbTransform = rt.job.transformMode === "raw" ? (rt.job.transform ?? null) : null;
          thumbnailDataUrl = await deps.captureVideoBlobThumbnail(storedBlob, thumbTransform);
        }
      } catch {
        // Non-fatal if browser cannot decode a frame thumbnail
      }
    }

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
      savedToDisk: activeVault?.kind === "opfs",
      opfsPath: rt.opfsPath,
      objectUrl: null,
      thumbnailDataUrl,
      waveformPeaks: finish.waveformPeaks,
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
    options: { readonly timesliceMs: number; readonly vault?: VaultStorage },
  ): Promise<{ readonly sessionId: string; readonly stemCount: number }> => {
    if (activeJobs.length > 0) {
      throw new Error("Recording session already active.");
    }

    const startTime = now();
    const sessionId = createSessionStamp(new Date(startTime));
    const planned = planParallelStemJobs(entries, sessionId, deps.isMimeSupported);
    if (planned.length === 0) {
      throw new Error("No armed sources available to record.");
    }

    const vault = options.vault ?? createMemoryVaultStorage();
    const entryMap = new Map(entries.map((e) => [e.id, e]));
    const runtimes: ActiveJobRuntime[] = [];

    try {
      for (const job of planned) {
        const entry = entryMap.get(job.sourceId);
        if (!entry) continue;

        const opfsPath = `takes/${sessionId}/${job.filename}`;
        const writable = await vault.openWritable(opfsPath);

        const rt: ActiveJobRuntime = {
          job,
          opfsPath,
          recorder: null as unknown as StemRecorderInstance,
          writable,
          writeChain: Promise.resolve(),
          bytes: 0,
          startedAtMs: startTime,
          finished: false,
          result: null,
        };

        const recorder = await deps.factory.create(entry, job, {
          onChunk: (chunk) => {
            const chunkSize = chunk instanceof Blob ? chunk.size : chunk.byteLength;
            if (chunkSize <= 0) return;
            rt.bytes += chunkSize;
            rt.writeChain = rt.writeChain.then(() => rt.writable.write(chunk));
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
      for (const rt of runtimes) {
        try {
          if (rt.recorder) await rt.recorder.stop();
        } catch {
          // ignore
        }
        try {
          await (rt.writable.abort ? rt.writable.abort() : rt.writable.close());
        } catch {
          // ignore
        }
      }
      throw err;
    }

    activeJobs = runtimes;
    activeSessionId = sessionId;
    activeVault = vault;
    startedAtMs = startTime;
    startedAtIso = new Date(startTime).toISOString();
    pausedAtMs = null;
    accumulatedPausedMs = 0;

    for (const rt of activeJobs) {
      rt.recorder.start(options.timesliceMs);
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
    if (activeJobs.length === 0 || !activeSessionId || !activeVault) return null;

    if (pausedAtMs !== null) {
      accumulatedPausedMs += Math.max(0, now() - pausedAtMs);
      pausedAtMs = null;
    }

    const durationMs = getElapsedMs();
    const endedAtIso = new Date(now()).toISOString();
    const sessionId = activeSessionId;
    const vault = activeVault;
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
    const manifestPath = `takes/${sessionId}/${sessionId}_session-manifest.json`;

    try {
      await vault.writeFile(manifestPath, manifestJson);
    } catch {
      // Non-fatal
    }

    activeJobs = [];
    activeSessionId = null;
    activeVault = null;
    startedAtMs = 0;
    startedAtIso = "";
    pausedAtMs = null;
    accumulatedPausedMs = 0;

    return {
      sessionId,
      startedAtIso,
      endedAtIso,
      durationMs,
      outputFolderName: vault.kind === "opfs" ? "OPFS" : null,
      manifestPath,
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
