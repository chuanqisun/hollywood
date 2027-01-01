import { extractSafeTrackSettings } from "./audio-constraints";
import { ensureAudioContextRunning } from "./audio-graph";
import { writeFileToDirectory } from "./file-export";
import { createPcmWavTrackRecorder } from "./pcm-worklet-recorder";
import { buildSessionManifest, buildStemFilename, createSessionId, serializeSessionManifest } from "./session-manifest";
import type { AudioSourceEntry, BitrateModeOption, DirectoryHandleLike, RecorderConfig, RecordingSessionRecord, RecordingStem } from "./types";

interface TrackRecordingResult {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly durationMs: number;
  readonly sampleRate: number | null;
  readonly channelCount: number | null;
  readonly bitDepth: 16 | 32 | null;
  readonly audioBitsPerSecond: number | null;
}

interface ActiveTrackRecorder {
  readonly entry: AudioSourceEntry;
  readonly index: number;
  readonly sourceLabelAtStart: string;
  readonly recordProcessed: boolean;
  readonly gainAtStart: number;
  readonly trackSettingsAtStart: Record<string, unknown>;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly canPause: boolean;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<TrackRecordingResult>;
}

export interface ActiveRecordingSession {
  readonly sessionId: string;
  readonly startedAtIso: string;
  readonly startedAtPerfMs: number;
  readonly trackCount: number;
  readonly canPause: boolean;
  readonly getElapsedMs: () => number;
  readonly getTotalBytes: () => number;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: (directoryHandle: DirectoryHandleLike | null) => Promise<RecordingSessionRecord>;
}

export async function startParallelRecordingSession(params: {
  readonly sources: readonly AudioSourceEntry[];
  readonly config: RecorderConfig;
  readonly onProgress: (activeBytes: number) => void;
}): Promise<ActiveRecordingSession> {
  const armedSources = params.sources.filter((entry) => entry.state$.value.armed && !entry.state$.value.ended);
  if (armedSources.length === 0) {
    throw new Error("No armed active sources to record. Add a microphone or system/tab audio source and arm it.");
  }

  const sessionId = createSessionId();
  const startedAtIso = new Date().toISOString();
  const startedAtPerfMs = performance.now();
  const trackBytes = new Map<string, number>();
  const activeTracks: ActiveTrackRecorder[] = [];

  const updateBytes = (sourceId: string, bytes: number) => {
    trackBytes.set(sourceId, bytes);
    let total = 0;
    for (const value of trackBytes.values()) total += value;
    params.onProgress(total);
  };

  try {
    for (let i = 0; i < armedSources.length; i += 1) {
      const entry = armedSources[i];
      const snapshot = entry.state$.value;
      const trackStartIso = new Date().toISOString();
      const trackStartPerfMs = performance.now();
      const trackSettingsAtStart = extractSafeTrackSettings(entry.audioTrack);

      const recorder =
        params.config.engine === "pcm-wav"
          ? await startPcmTrack(entry, params.config, (bytes) => {
              patchSourceState(entry, { recordingBytes: bytes });
              updateBytes(entry.id, bytes);
            })
          : startMediaRecorderTrack(entry, params.config, (bytes) => {
              patchSourceState(entry, { recordingBytes: bytes });
              updateBytes(entry.id, bytes);
            });

      patchSourceState(entry, {
        recordingActive: true,
        recordingBytes: 0,
        captureBackendNote: recorder.backendNote,
      });

      activeTracks.push({
        entry,
        index: i,
        sourceLabelAtStart: snapshot.label,
        recordProcessed: snapshot.recordProcessed,
        gainAtStart: snapshot.gain,
        trackSettingsAtStart,
        startedAtIso: trackStartIso,
        startedAtPerfMs: trackStartPerfMs,
        canPause: recorder.canPause,
        pause: recorder.pause,
        resume: recorder.resume,
        stop: recorder.stop,
      });
    }
  } catch (error) {
    await Promise.allSettled(activeTracks.map((t) => t.stop()));
    for (const entry of armedSources) {
      patchSourceState(entry, { recordingActive: false, recordingBytes: 0, captureBackendNote: null });
    }
    throw error;
  }

  let paused = false;
  let accumulatedActiveMs = 0;
  let segmentStartPerfMs = startedAtPerfMs;

  const getElapsedMs = (): number => {
    if (paused) return accumulatedActiveMs;
    return accumulatedActiveMs + (performance.now() - segmentStartPerfMs);
  };

  const getTotalBytes = (): number => {
    let total = 0;
    for (const value of trackBytes.values()) total += value;
    return total;
  };

  const pause = (): void => {
    if (paused) return;
    accumulatedActiveMs += performance.now() - segmentStartPerfMs;
    paused = true;
    for (const track of activeTracks) {
      track.pause();
    }
  };

  const resume = (): void => {
    if (!paused) return;
    paused = false;
    segmentStartPerfMs = performance.now();
    for (const track of activeTracks) {
      track.resume();
    }
  };

  const stop = async (directoryHandle: DirectoryHandleLike | null): Promise<RecordingSessionRecord> => {
    const durationMs = Math.max(0, Math.round(getElapsedMs()));
    const stoppedAtIso = new Date().toISOString();

    const settled = await Promise.allSettled(activeTracks.map((track) => track.stop()));
    const stems: RecordingStem[] = [];

    for (let i = 0; i < activeTracks.length; i += 1) {
      const track = activeTracks[i];
      patchSourceState(track.entry, { recordingActive: false, recordingBytes: 0, captureBackendNote: null });

      const outcome = settled[i];
      if (outcome.status !== "fulfilled") continue;
      const result = outcome.value;

      const fileName = buildStemFilename({
        sessionId,
        index: track.index,
        sourceLabel: track.sourceLabelAtStart,
        sourceKind: track.entry.kind,
        engine: params.config.engine,
        mimeType: result.mimeType,
      });

      let savedToDirectory = false;
      let directoryWriteError: string | null = null;
      if (directoryHandle) {
        const writeResult = await writeFileToDirectory(directoryHandle, fileName, result.blob);
        savedToDirectory = writeResult.ok;
        directoryWriteError = writeResult.error;
      }

      stems.push({
        id: `${sessionId}-stem-${track.index + 1}`,
        sessionId,
        sourceId: track.entry.id,
        sourceLabel: track.sourceLabelAtStart,
        sourceKind: track.entry.kind,
        fileName,
        mimeType: result.mimeType,
        engine: params.config.engine,
        sizeBytes: result.blob.size,
        durationMs: Math.round(result.durationMs > 0 ? result.durationMs : durationMs),
        startedAtIso: track.startedAtIso,
        startedAtPerfMs: track.startedAtPerfMs,
        stoppedAtIso,
        sampleRate: result.sampleRate,
        channelCount: result.channelCount,
        bitDepth: result.bitDepth,
        audioBitsPerSecond: result.audioBitsPerSecond,
        recordProcessed: track.recordProcessed,
        gainAtStart: track.gainAtStart,
        trackSettings: track.trackSettingsAtStart,
        blob: result.blob,
        objectUrl: URL.createObjectURL(result.blob),
        savedToDirectory,
        directoryWriteError,
      });
    }

    const manifest = buildSessionManifest({
      sessionId,
      startedAtIso,
      startedAtPerfMs,
      stoppedAtIso,
      durationMs,
      engine: params.config.engine,
      stems,
    });
    const manifestJson = serializeSessionManifest(manifest);

    let savedManifestToDirectory = false;
    let manifestWriteError: string | null = null;
    if (directoryHandle) {
      const manifestResult = await writeFileToDirectory(directoryHandle, `${sessionId}__session-manifest.json`, manifestJson);
      savedManifestToDirectory = manifestResult.ok;
      manifestWriteError = manifestResult.error;
    }

    return {
      sessionId,
      startedAtIso,
      startedAtPerfMs,
      stoppedAtIso,
      durationMs,
      engine: params.config.engine,
      stems,
      manifestJson,
      savedManifestToDirectory,
      manifestWriteError,
    };
  };

  return {
    sessionId,
    startedAtIso,
    startedAtPerfMs,
    trackCount: activeTracks.length,
    canPause: activeTracks.every((t) => t.canPause),
    getElapsedMs,
    getTotalBytes,
    pause,
    resume,
    stop,
  };
}

function startMediaRecorderTrack(
  entry: AudioSourceEntry,
  config: RecorderConfig,
  onBytes: (bytes: number) => void,
): {
  readonly backendNote: string;
  readonly canPause: boolean;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<TrackRecordingResult>;
} {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("MediaRecorder API is not supported in this browser.");
  }

  const snapshot = entry.state$.value;
  const targetStream = snapshot.recordProcessed ? entry.graph.processedStream : entry.audioStream;
  const { recorder, resolvedMimeType } = constructMediaRecorderWithFallback(targetStream, config);

  const chunks: Blob[] = [];
  let accumulatedBytes = 0;
  const startPerf = performance.now();
  let paused = false;
  let pausedMs = 0;
  let pauseStartedAt = 0;

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
      accumulatedBytes += event.data.size;
      onBytes(accumulatedBytes);
    }
  };

  recorder.start(500);

  return {
    backendNote: `MediaRecorder (${resolvedMimeType || "browser default"})`,
    canPause: typeof recorder.pause === "function" && typeof recorder.resume === "function",
    pause: () => {
      if (recorder.state === "recording") {
        paused = true;
        pauseStartedAt = performance.now();
        recorder.pause();
      }
    },
    resume: () => {
      if (recorder.state === "paused") {
        if (paused) {
          pausedMs += performance.now() - pauseStartedAt;
          paused = false;
        }
        recorder.resume();
      }
    },
    stop: () =>
      new Promise<TrackRecordingResult>((resolve) => {
        const finalize = () => {
          const finalPausedMs = paused ? pausedMs + (performance.now() - pauseStartedAt) : pausedMs;
          const durationMs = Math.max(0, performance.now() - startPerf - finalPausedMs);
          const mimeType = recorder.mimeType || resolvedMimeType || chunks[0]?.type || "audio/webm";
          const blob = new Blob(chunks, { type: mimeType });
          const settings = extractSafeTrackSettings(entry.audioTrack);
          resolve({
            blob,
            mimeType,
            durationMs,
            sampleRate: typeof settings.sampleRate === "number" ? settings.sampleRate : entry.graph.context.sampleRate,
            channelCount: typeof settings.channelCount === "number" ? settings.channelCount : null,
            bitDepth: null,
            audioBitsPerSecond: config.audioBitsPerSecond,
          });
        };

        if (recorder.state === "inactive") {
          finalize();
          return;
        }

        recorder.onstop = finalize;
        recorder.stop();
      }),
  };
}

async function startPcmTrack(
  entry: AudioSourceEntry,
  config: RecorderConfig,
  onBytes: (bytes: number) => void,
): Promise<{
  readonly backendNote: string;
  readonly canPause: boolean;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<TrackRecordingResult>;
}> {
  await ensureAudioContextRunning(entry.graph.context);
  const snapshot = entry.state$.value;
  const settings = extractSafeTrackSettings(entry.audioTrack);
  const detectedChannels = typeof settings.channelCount === "number" && settings.channelCount >= 1 ? settings.channelCount : entry.kind === "display" ? 2 : 1;

  const inputNode = snapshot.recordProcessed ? entry.graph.gainNode : entry.graph.sourceNode;
  const pcmRecorder = await createPcmWavTrackRecorder({
    context: entry.graph.context,
    inputNode,
    channelCount: detectedChannels,
    bitDepth: config.wavBitDepth,
    onBytes,
  });

  return {
    backendNote: `PCM WAV ${config.wavBitDepth}-bit (${pcmRecorder.backend})`,
    canPause: true,
    pause: pcmRecorder.pause,
    resume: pcmRecorder.resume,
    stop: async () => {
      const result = await pcmRecorder.stop();
      return {
        blob: result.blob,
        mimeType: "audio/wav",
        durationMs: result.durationMs,
        sampleRate: result.sampleRate,
        channelCount: result.channelCount,
        bitDepth: config.wavBitDepth,
        audioBitsPerSecond: null,
      };
    },
  };
}

function constructMediaRecorderWithFallback(stream: MediaStream, config: RecorderConfig): { recorder: MediaRecorder; resolvedMimeType: string } {
  type ExtendedOptions = MediaRecorderOptions & { audioBitrateMode?: BitrateModeOption };

  const mimeSupported = config.mimeType && MediaRecorder.isTypeSupported(config.mimeType) ? config.mimeType : "";
  const candidates: ExtendedOptions[] = [];

  if (mimeSupported) {
    candidates.push({
      mimeType: mimeSupported,
      audioBitsPerSecond: config.audioBitsPerSecond,
      audioBitrateMode: config.audioBitrateMode,
    });
    candidates.push({
      mimeType: mimeSupported,
      audioBitsPerSecond: config.audioBitsPerSecond,
    });
    candidates.push({ mimeType: mimeSupported });
  }

  candidates.push({
    audioBitsPerSecond: config.audioBitsPerSecond,
    audioBitrateMode: config.audioBitrateMode,
  });
  candidates.push({ audioBitsPerSecond: config.audioBitsPerSecond });
  candidates.push({});

  let lastError: unknown = null;
  for (const options of candidates) {
    try {
      const recorder = new MediaRecorder(stream, options);
      return { recorder, resolvedMimeType: recorder.mimeType || options.mimeType || "" };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function patchSourceState(entry: AudioSourceEntry, patch: Partial<AudioSourceEntry["state$"]["value"]>): void {
  if (entry.state$.closed) return;
  entry.state$.next({
    ...entry.state$.value,
    ...patch,
  });
}
