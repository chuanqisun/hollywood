import type { VideoTransform } from "../../shared/media-types";
import type { AudioEngine } from "../sources/audio/audio-engine";
import { downsampleWaveformPeaks } from "../sources/audio/wav-encoder";
import { captureVideoStreamThumbnail, createBakedCanvasStream, type BakedCanvasHandle } from "../sources/shared/canvas-capture";
import type { SourceHandle } from "../sources/types";
import type { PlannedStemJob, StemRecorderCallbacks, StemRecorderFactory, StemRecorderInstance } from "./parallel-recorder";

export function createBrowserStemRecorderFactory(audioEngine: AudioEngine): StemRecorderFactory {
  return {
    async create(source: SourceHandle, job: PlannedStemJob, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance> {
      if (job.engine === "wav-16" || job.engine === "wav-32f") {
        const audioStream = resolveAudioRecordStream(source, job, audioEngine);
        return audioEngine.createWavRecorder(audioStream, job.engine === "wav-32f" ? 32 : 16, callbacks);
      }

      let bakedHandle: BakedCanvasHandle | null = null;
      const targetStream = resolveMediaRecorderStream(source, job, audioEngine, (handle) => {
        bakedHandle = handle;
      });

      const options: MediaRecorderOptions = {};
      if (job.mimeType && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(job.mimeType)) {
        options.mimeType = job.mimeType;
      }
      if (job.trackKind === "audio") options.audioBitsPerSecond = job.bitsPerSecond;
      else options.videoBitsPerSecond = job.bitsPerSecond;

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
        if (job.trackKind === "video") {
          const thumbTransform = job.transformMode === "raw" ? (job.transform ?? null) : null;
          thumbnailPromise = captureVideoStreamThumbnail(targetStream, thumbTransform);
        } else {
          const branch = audioEngine.getBranch(source.id);
          if (branch) {
            audioPeaks.push(branch.sampleMeter().peak);
            audioPeakTimer = setInterval(() => {
              if (!paused) audioPeaks.push(branch.sampleMeter().peak);
            }, 100);
          }
        }
      };

      return {
        start(timesliceMs) {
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
            recorder.onstop = () => void finalize();
            recorder.stop();
          });
        },
      };
    },
  };
}

function resolveAudioRecordStream(source: SourceHandle, job: PlannedStemJob, audioEngine: AudioEngine): MediaStream {
  if (job.recordProcessedGain) {
    const branch = audioEngine.getBranch(source.id);
    if (branch) return branch.processedStream;
  }
  return new MediaStream(source.stream$.value.getAudioTracks());
}

function resolveMediaRecorderStream(
  source: SourceHandle,
  job: PlannedStemJob,
  audioEngine: AudioEngine,
  onBakedCreated: (handle: BakedCanvasHandle) => void,
): MediaStream {
  if (job.trackKind === "audio") return resolveAudioRecordStream(source, job, audioEngine);

  const state = source.state$.value;
  const sourceStream = source.stream$.value;
  let videoTrack: MediaStreamTrack | undefined;

  if (job.transformMode === "baked" && (state.kind === "camera" || state.kind === "screen")) {
    const handle = createBakedCanvasStream(
      sourceStream,
      (): VideoTransform => {
        const cur = source.state$.value;
        return cur.kind === "camera" || cur.kind === "screen" ? cur.transform : { flipH: false, flipV: false, rotation: 0 };
      },
      state.frameRate || 30,
    );
    onBakedCreated(handle);
    videoTrack = handle.stream.getVideoTracks()[0];
  } else {
    videoTrack = sourceStream.getVideoTracks()[0];
  }

  return new MediaStream(videoTrack ? [videoTrack] : []);
}
