import { patchCameraState, readTrackSettings } from "./camera-manager";
import type {
  CameraSession,
  DirectoryHandleLike,
  FileHandleLike,
  RecordedClip,
  RecordingSettings,
  TransformRecordMode,
  VideoTransform,
  WritableFileStreamLike,
} from "./camera-types";
import { createBakedVideoPipeline, type BakedVideoPipeline } from "./canvas-pipeline";
import { buildClipFilename, buildSessionManifest, formatTimestampForFilename, type SessionManifest } from "./session-manifest";
import { buildFfmpegFilter } from "./transform-math";

interface ActiveTrackRecorder {
  readonly session: CameraSession;
  readonly recorder: MediaRecorder;
  readonly filename: string;
  readonly mimeType: string;
  readonly transformSnapshot: VideoTransform;
  readonly transformMode: TransformRecordMode;
  readonly bakedPipeline: BakedVideoPipeline | null;
  readonly fileHandle: FileHandleLike | null;
  readonly writable: WritableFileStreamLike | null;
  readonly completionPromise: Promise<RecordedClip | null>;
  getError(): string | null;
}

export interface StopRecordingSummary {
  readonly clips: readonly RecordedClip[];
  readonly manifest: SessionManifest;
  readonly manifestSavedToFolder: boolean;
  readonly errors: readonly string[];
}

export interface ParallelRecordingController {
  start(
    armedSessions: readonly CameraSession[],
    settings: RecordingSettings,
    folderHandle: DirectoryHandleLike | null,
  ): Promise<{ readonly startedCount: number; readonly errors: readonly string[] }>;
  pause(): void;
  resume(): void;
  stop(): Promise<StopRecordingSummary | null>;
  getElapsedMs(): number;
  isActive(): boolean;
}

export async function pickOutputDirectory(): Promise<DirectoryHandleLike | null> {
  const pickerHost = globalThis as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<DirectoryHandleLike> };
  if (typeof pickerHost.showDirectoryPicker !== "function") {
    throw new Error("window.showDirectoryPicker is not supported in this browser.");
  }
  return pickerHost.showDirectoryPicker({ mode: "readwrite" });
}

export function createParallelRecordingController(): ParallelRecordingController {
  let activeRecorders: ActiveTrackRecorder[] = [];
  let activeSessionId = "";
  let activeSettings: RecordingSettings | null = null;
  let activeFolder: DirectoryHandleLike | null = null;
  let startedAtMs = 0;
  let pausedAtMs: number | null = null;
  let accumulatedPausedMs = 0;

  const computeElapsedMs = (): number => {
    if (startedAtMs === 0) return 0;
    const referenceMs = pausedAtMs ?? Date.now();
    return Math.max(0, referenceMs - startedAtMs - accumulatedPausedMs);
  };

  return {
    async start(armedSessions, settings, folderHandle) {
      if (activeRecorders.length > 0) {
        return { startedCount: 0, errors: ["Recording is already in progress."] };
      }

      const eligible = armedSessions.filter((s) => !s.state$.closed && !s.state$.value.trackEnded);
      if (eligible.length === 0) {
        return { startedCount: 0, errors: ["No armed live cameras available to record."] };
      }

      const now = new Date();
      const sessionTimestamp = formatTimestampForFilename(now);
      activeSessionId = `session-${sessionTimestamp}`;
      activeSettings = { ...settings };
      activeFolder = folderHandle;
      startedAtMs = Date.now();
      pausedAtMs = null;
      accumulatedPausedMs = 0;

      const errors: string[] = [];
      const started: ActiveTrackRecorder[] = [];

      const results = await Promise.all(
        eligible.map((session) =>
          startSingleCameraRecorder({
            session,
            sessionId: activeSessionId,
            sessionTimestamp,
            settings,
            folderHandle,
            getElapsedMs: computeElapsedMs,
          }),
        ),
      );

      for (const result of results) {
        if (result.recorder) {
          started.push(result.recorder);
        } else if (result.error) {
          errors.push(result.error);
        }
      }

      activeRecorders = started;
      if (started.length === 0) {
        startedAtMs = 0;
        activeSettings = null;
        activeFolder = null;
      }

      return { startedCount: started.length, errors };
    },

    pause() {
      if (activeRecorders.length === 0 || pausedAtMs !== null) return;
      pausedAtMs = Date.now();
      for (const entry of activeRecorders) {
        if (entry.recorder.state === "recording") {
          try {
            entry.recorder.pause();
            patchCameraState(entry.session.state$, { recordingStatus: "paused" });
          } catch {
            // Some codecs/browsers disallow pause
          }
        }
      }
    },

    resume() {
      if (activeRecorders.length === 0 || pausedAtMs === null) return;
      accumulatedPausedMs += Date.now() - pausedAtMs;
      pausedAtMs = null;
      for (const entry of activeRecorders) {
        if (entry.recorder.state === "paused") {
          try {
            entry.recorder.resume();
            patchCameraState(entry.session.state$, { recordingStatus: "recording" });
          } catch {
            // Ignore resume failure if already ended
          }
        }
      }
    },

    async stop() {
      if (activeRecorders.length === 0) return null;

      const recordersToStop = activeRecorders;
      const folder = activeFolder;
      const sessionId = activeSessionId;
      const settings = activeSettings ?? { mimeType: "", videoBitsPerSecond: 8_000_000, timesliceMs: 1000 };

      activeRecorders = [];
      activeFolder = null;
      activeSettings = null;

      for (const entry of recordersToStop) {
        patchCameraState(entry.session.state$, { recordingStatus: "stopping" });
        if (entry.recorder.state !== "inactive") {
          try {
            entry.recorder.stop();
          } catch {
            // Recorder may already be stopping
          }
        }
      }

      const settledClips = await Promise.all(recordersToStop.map((entry) => entry.completionPromise));
      const clips = settledClips.filter((clip): clip is RecordedClip => clip !== null);
      const errors: string[] = [];

      for (const entry of recordersToStop) {
        const err = entry.getError();
        if (err) errors.push(err);
      }

      startedAtMs = 0;
      pausedAtMs = null;
      accumulatedPausedMs = 0;

      const manifest = buildSessionManifest({
        sessionId,
        createdAtIso: new Date().toISOString(),
        storageMode: folder ? "folder" : "memory",
        folderName: folder ? folder.name : null,
        recordingSettings: settings,
        clips,
      });

      let manifestSavedToFolder = false;
      if (folder) {
        try {
          const manifestFileHandle = await folder.getFileHandle("session-manifest.json", { create: true });
          const manifestWritable = await manifestFileHandle.createWritable();
          await manifestWritable.write(JSON.stringify(manifest, null, 2));
          await manifestWritable.close();
          manifestSavedToFolder = true;
        } catch (err) {
          errors.push(`Failed to write session-manifest.json: ${formatRecorderError(err)}`);
        }
      }

      return {
        clips,
        manifest,
        manifestSavedToFolder,
        errors,
      };
    },

    getElapsedMs: computeElapsedMs,
    isActive: () => activeRecorders.length > 0,
  };
}

interface StartSingleOptions {
  readonly session: CameraSession;
  readonly sessionId: string;
  readonly sessionTimestamp: string;
  readonly settings: RecordingSettings;
  readonly folderHandle: DirectoryHandleLike | null;
  readonly getElapsedMs: () => number;
}

async function startSingleCameraRecorder(options: StartSingleOptions): Promise<{ readonly recorder?: ActiveTrackRecorder; readonly error?: string }> {
  const { session, sessionId, sessionTimestamp, settings, folderHandle, getElapsedMs } = options;
  const cameraState = session.state$.value;
  const transformSnapshot: VideoTransform = { ...cameraState.transform };
  const transformMode: TransformRecordMode = cameraState.transformMode;

  let bakedPipeline: BakedVideoPipeline | null = null;
  let fileHandle: FileHandleLike | null = null;
  let writable: WritableFileStreamLike | null = null;

  try {
    let sourceStream: MediaStream = session.stream;
    let width = cameraState.settings.width ?? cameraState.telemetry.width;
    let height = cameraState.settings.height ?? cameraState.telemetry.height;
    let frameRate = cameraState.settings.frameRate ?? cameraState.telemetry.frameRate;

    if (transformMode === "baked") {
      bakedPipeline = await createBakedVideoPipeline(session.videoTrack, transformSnapshot, session.audioTrack);
      sourceStream = bakedPipeline.stream;
      width = bakedPipeline.width;
      height = bakedPipeline.height;
      frameRate = bakedPipeline.frameRate;
    }

    const recorderOptions = buildMediaRecorderOptions(settings);
    const recorder = new MediaRecorder(sourceStream, recorderOptions);
    const effectiveMimeType = recorder.mimeType || settings.mimeType || "video/webm";

    const filename = buildClipFilename({
      sessionTimestamp,
      cameraIndex: session.index,
      cameraLabel: cameraState.label,
      mimeType: effectiveMimeType,
      transformMode,
    });

    if (folderHandle) {
      fileHandle = await folderHandle.getFileHandle(filename, { create: true });
      writable = await fileHandle.createWritable();
    }

    const chunks: Blob[] = [];
    let recordedBytes = 0;
    let writeChain: Promise<void> = Promise.resolve();
    let captureError: string | null = null;

    const completionPromise = new Promise<RecordedClip | null>((resolve) => {
      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0) return;
        const chunk = event.data;
        recordedBytes += chunk.size;

        if (!session.state$.closed) {
          const prev = session.state$.value;
          session.state$.next({
            ...prev,
            telemetry: {
              ...prev.telemetry,
              recordedBytes,
            },
          });
        }

        if (writable) {
          writeChain = writeChain
            .then(() => writable!.write(chunk))
            .catch((err) => {
              captureError = `${cameraState.label}: disk write failed — ${formatRecorderError(err)}`;
            });
        } else {
          chunks.push(chunk);
        }
      };

      recorder.onerror = (event: Event) => {
        const mediaErr = (event as unknown as { error?: Error }).error;
        captureError = `${cameraState.label}: recorder error — ${formatRecorderError(mediaErr ?? "Unknown MediaRecorder error")}`;
      };

      recorder.onstop = async () => {
        const durationMs = getElapsedMs();
        const latestSettings = readTrackSettings(session.videoTrack);

        try {
          await writeChain;
          if (writable) {
            await writable.close();
          }
        } catch (err) {
          captureError = `${cameraState.label}: failed to finalize file — ${formatRecorderError(err)}`;
        } finally {
          bakedPipeline?.stop();
          patchCameraState(session.state$, { recordingStatus: "idle" });
        }

        let blob: Blob | null = null;
        let objectUrl: string | null = null;
        let finalSizeBytes = recordedBytes;

        if (fileHandle) {
          try {
            const file = await fileHandle.getFile();
            blob = file;
            finalSizeBytes = file.size || recordedBytes;
            objectUrl = URL.createObjectURL(file);
          } catch {
            // File exists on disk even if preview readback fails
          }
        } else if (chunks.length > 0) {
          blob = new Blob(chunks, { type: effectiveMimeType });
          finalSizeBytes = blob.size;
          objectUrl = URL.createObjectURL(blob);
        }

        if (finalSizeBytes === 0 && !fileHandle) {
          resolve(null);
          return;
        }

        const ffmpegFilter = transformMode === "raw" ? buildFfmpegFilter(transformSnapshot) : null;

        resolve({
          id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          sessionId,
          cameraId: session.id,
          cameraLabel: cameraState.label,
          filename,
          mimeType: effectiveMimeType,
          sizeBytes: finalSizeBytes,
          durationMs,
          width: transformMode === "baked" ? width : (latestSettings.width ?? width),
          height: transformMode === "baked" ? height : (latestSettings.height ?? height),
          frameRate: latestSettings.frameRate ?? frameRate,
          recordedAtIso: new Date().toISOString(),
          transform: transformSnapshot,
          transformMode,
          ffmpegFilter,
          hasAudio: session.audioTrack !== null,
          savedToFolder: fileHandle !== null,
          objectUrl,
          blob,
          cameraSettingsSnapshot: latestSettings,
        });
      };
    });

    if (!session.state$.closed) {
      const prev = session.state$.value;
      session.state$.next({
        ...prev,
        recordingStatus: "recording",
        telemetry: {
          ...prev.telemetry,
          recordedBytes: 0,
        },
      });
    }

    if (settings.timesliceMs > 0) {
      recorder.start(settings.timesliceMs);
    } else {
      recorder.start();
    }

    return {
      recorder: {
        session,
        recorder,
        filename,
        mimeType: effectiveMimeType,
        transformSnapshot,
        transformMode,
        bakedPipeline,
        fileHandle,
        writable,
        completionPromise,
        getError: () => captureError,
      },
    };
  } catch (err) {
    bakedPipeline?.stop();
    if (writable) {
      try {
        await writable.close();
      } catch {
        // Ignore cleanup failure
      }
    }
    patchCameraState(session.state$, { recordingStatus: "idle" });
    return {
      error: `${cameraState.label}: failed to start recording — ${formatRecorderError(err)}`,
    };
  }
}

function buildMediaRecorderOptions(settings: RecordingSettings): MediaRecorderOptions {
  const options: MediaRecorderOptions = {};
  if (settings.mimeType && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(settings.mimeType)) {
    options.mimeType = settings.mimeType;
  }
  if (settings.videoBitsPerSecond > 0) {
    options.videoBitsPerSecond = settings.videoBitsPerSecond;
  }
  return options;
}

function formatRecorderError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}
