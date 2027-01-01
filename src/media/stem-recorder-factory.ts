import type { PlannedStemJob, StemRecorderCallbacks, StemRecorderFactory, StemRecorderInstance } from "../core/parallel-recorder";
import type { SourceEntry, VideoTransform } from "../core/types";
import { downsampleWaveformPeaks } from "../core/wav-encoder";
import type { AudioEngine } from "./audio-engine";
import { captureVideoStreamThumbnail, createBakedCanvasStream, type BakedCanvasHandle } from "./canvas-transform";

export function createBrowserStemRecorderFactory(audioEngine: AudioEngine): StemRecorderFactory {
  return {
    async create(entry: SourceEntry, job: PlannedStemJob, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance> {
      if (job.engine === "wav-16" || job.engine === "wav-32f") {
        const audioStream = resolveAudioRecordStream(entry, job, audioEngine);
        return audioEngine.createWavRecorder(audioStream, job.engine === "wav-32f" ? 32 : 16, callbacks);
      }

      let bakedHandle: BakedCanvasHandle | null = null;
      const targetStream = resolveMediaRecorderStream(entry, job, audioEngine, (handle) => {
        bakedHandle = handle;
      });

      const options: MediaRecorderOptions = {};
      if (job.mimeType && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(job.mimeType)) {
        options.mimeType = job.mimeType;
      }
      if (job.trackKind === "audio") {
        options.audioBitsPerSecond = job.bitsPerSecond;
      } else {
        options.videoBitsPerSecond = job.bitsPerSecond;
      }

      const recorder = new MediaRecorder(targetStream, options);
      let recordedBytes = 0;
      let paused = false;
      let thumbnailPromise: Promise<string | null> | null = null;
      let audioPeakTimer: ReturnType<typeof setInterval> | null = null;
      const audioPeaks: number[] = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          recordedBytes += event.data.size;
          callbacks.onChunk(event.data);
        }
      };

      const startVisualCapture = () => {
        if (job.trackKind !== "audio") {
          const thumbTransform = job.transformMode === "raw" ? (job.transform ?? null) : null;
          thumbnailPromise = captureVideoStreamThumbnail(targetStream, thumbTransform);
        } else {
          const branch = audioEngine.getBranch(entry.id);
          if (branch) {
            audioPeaks.push(branch.sampleMeter().peak);
            audioPeakTimer = setInterval(() => {
              if (!paused) {
                audioPeaks.push(branch.sampleMeter().peak);
              }
            }, 100);
          }
        }
      };

      return {
        start(timesliceMs: number) {
          paused = false;
          recorder.start(Math.max(250, timesliceMs));
          startVisualCapture();
        },
        pause() {
          paused = true;
          if (recorder.state === "recording") recorder.pause();
        },
        resume() {
          paused = false;
          if (recorder.state === "paused") recorder.resume();
        },
        stop() {
          return new Promise((resolve) => {
            const finalize = async () => {
              if (audioPeakTimer !== null) {
                clearInterval(audioPeakTimer);
                audioPeakTimer = null;
              }
              const thumbnailDataUrl = thumbnailPromise ? await thumbnailPromise.catch(() => null) : null;
              bakedHandle?.stop();
              bakedHandle = null;
              resolve({
                blob: null,
                sizeBytes: recordedBytes,
                mimeType: recorder.mimeType || job.mimeType,
                thumbnailDataUrl,
                waveformPeaks: job.trackKind === "audio" ? downsampleWaveformPeaks(audioPeaks, 40) : undefined,
              });
            };
            if (recorder.state === "inactive") {
              void finalize();
              return;
            }
            recorder.onstop = () => {
              void finalize();
            };
            recorder.stop();
          });
        },
      };
    },
  };
}

function resolveAudioRecordStream(entry: SourceEntry, job: PlannedStemJob, audioEngine: AudioEngine): MediaStream {
  if (job.recordProcessedGain) {
    const branch = audioEngine.getBranch(entry.id);
    if (branch) return branch.processedStream;
  }
  const tracks = entry.stream$.value.getAudioTracks();
  return new MediaStream(tracks);
}

function resolveMediaRecorderStream(
  entry: SourceEntry,
  job: PlannedStemJob,
  audioEngine: AudioEngine,
  onBakedCreated: (handle: BakedCanvasHandle) => void,
): MediaStream {
  if (job.trackKind === "audio") {
    return resolveAudioRecordStream(entry, job, audioEngine);
  }

  const state = entry.state$.value;
  const sourceStream = entry.stream$.value;
  const needsBaked = job.transformMode === "baked" && (state.kind === "camera" || state.kind === "screen");
  let videoTrack: MediaStreamTrack | undefined;

  if (needsBaked) {
    const fps = state.frameRate || 30;
    const handle = createBakedCanvasStream(
      sourceStream,
      (): VideoTransform => {
        const cur = entry.state$.value;
        return cur.kind === "camera" || cur.kind === "screen" ? cur.transform : { flipH: false, flipV: false, rotation: 0 };
      },
      fps,
    );
    onBakedCreated(handle);
    videoTrack = handle.stream.getVideoTracks()[0];
  } else {
    videoTrack = sourceStream.getVideoTracks()[0];
  }

  const tracks: MediaStreamTrack[] = [];
  if (videoTrack) tracks.push(videoTrack);
  if (job.trackKind === "muxed") {
    tracks.push(...sourceStream.getAudioTracks());
  }
  return new MediaStream(tracks);
}
