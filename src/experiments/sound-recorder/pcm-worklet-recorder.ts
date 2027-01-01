import type { WavBitDepth } from "./types";
import { createWavBlob, estimateWavByteSize, mergeChannelChunks } from "./wav-encoder";

const PROCESSOR_NAME = "sound-recorder-pcm-capture";
const CHUNK_FRAMES = 4096;

const PCM_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.channelCount = Math.max(1, Number(opts.channelCount) || 2);
    this.chunkSize = Math.max(128, Number(opts.chunkSize) || 4096);
    this.paused = false;
    this.stopped = false;
    this.resetBuffers();

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "pause") {
        this.paused = true;
      } else if (msg.type === "resume") {
        this.paused = false;
      } else if (msg.type === "stop") {
        this.stopped = true;
        this.flush(true);
      }
    };
  }

  resetBuffers() {
    this.buffers = Array.from({ length: this.channelCount }, () => new Float32Array(this.chunkSize));
    this.offset = 0;
  }

  flush(isFinal) {
    if (this.offset > 0) {
      const channels = this.buffers.map((buf) => buf.slice(0, this.offset));
      const transfer = channels.map((arr) => arr.buffer);
      this.port.postMessage({ type: "chunk", channels, frameCount: this.offset }, transfer);
      this.resetBuffers();
    }
    if (isFinal) {
      this.port.postMessage({ type: "flushed" });
    }
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0];
    if (!this.paused && input && input.length > 0 && input[0]) {
      const frameCount = input[0].length;
      let readOffset = 0;
      while (readOffset < frameCount) {
        const space = this.chunkSize - this.offset;
        const count = Math.min(space, frameCount - readOffset);
        for (let ch = 0; ch < this.channelCount; ch += 1) {
          const src = input[ch] || input[0];
          this.buffers[ch].set(src.subarray(readOffset, readOffset + count), this.offset);
        }
        this.offset += count;
        readOffset += count;
        if (this.offset >= this.chunkSize) {
          this.flush(false);
        }
      }
    }
    return true;
  }
}

registerProcessor("${PROCESSOR_NAME}", PcmCaptureProcessor);
`;

const loadedContexts = new WeakMap<AudioContext, Promise<void>>();

export interface PcmWavTrackRecorderParams {
  readonly context: AudioContext;
  readonly inputNode: AudioNode;
  readonly channelCount: number;
  readonly bitDepth: WavBitDepth;
  readonly onBytes: (estimatedBytes: number) => void;
}

export interface PcmWavTrackResult {
  readonly blob: Blob;
  readonly sampleRate: number;
  readonly channelCount: number;
  readonly frameCount: number;
  readonly durationMs: number;
  readonly backend: "AudioWorklet" | "ScriptProcessor fallback";
}

export interface PcmWavTrackRecorder {
  readonly backend: "AudioWorklet" | "ScriptProcessor fallback";
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<PcmWavTrackResult>;
}

export async function createPcmWavTrackRecorder(params: PcmWavTrackRecorderParams): Promise<PcmWavTrackRecorder> {
  const safeChannels = Math.max(1, Math.min(16, Math.round(params.channelCount || 2)));

  if (typeof AudioWorkletNode !== "undefined" && params.context.audioWorklet) {
    try {
      await ensureWorkletModuleLoaded(params.context);
      return createWorkletRecorder({ ...params, channelCount: safeChannels });
    } catch {
      // Fall through to ScriptProcessorNode fallback
    }
  }

  return createScriptProcessorRecorder({ ...params, channelCount: safeChannels });
}

function ensureWorkletModuleLoaded(context: AudioContext): Promise<void> {
  const existing = loadedContexts.get(context);
  if (existing) return existing;

  const loadPromise = (async () => {
    const blob = new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" });
    const moduleUrl = URL.createObjectURL(blob);
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
  })();

  loadedContexts.set(context, loadPromise);
  loadPromise.catch(() => {
    loadedContexts.delete(context);
  });

  return loadPromise;
}

function createWorkletRecorder(params: PcmWavTrackRecorderParams): PcmWavTrackRecorder {
  const { context, inputNode, channelCount, bitDepth, onBytes } = params;
  const chunks: Float32Array[][] = [];
  let totalFrames = 0;
  let stopped = false;
  let resolveFlush: (() => void) | null = null;

  const workletNode = new AudioWorkletNode(context, PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount,
    channelCountMode: "explicit",
    processorOptions: {
      channelCount,
      chunkSize: CHUNK_FRAMES,
    },
  });

  const silentSink = context.createGain();
  silentSink.gain.value = 0;

  workletNode.port.onmessage = (event: MessageEvent) => {
    const msg = event.data as { type?: string; channels?: Float32Array[]; frameCount?: number } | null;
    if (!msg) return;

    if (msg.type === "chunk" && Array.isArray(msg.channels)) {
      chunks.push(msg.channels);
      totalFrames += msg.frameCount ?? msg.channels[0]?.length ?? 0;
      onBytes(estimateWavByteSize(totalFrames, channelCount, bitDepth));
    } else if (msg.type === "flushed") {
      resolveFlush?.();
      resolveFlush = null;
    }
  };

  inputNode.connect(workletNode);
  workletNode.connect(silentSink);
  silentSink.connect(context.destination);

  return {
    backend: "AudioWorklet",
    pause: () => {
      if (!stopped) workletNode.port.postMessage({ type: "pause" });
    },
    resume: () => {
      if (!stopped) workletNode.port.postMessage({ type: "resume" });
    },
    stop: async () => {
      if (!stopped) {
        stopped = true;
        await new Promise<void>((resolve) => {
          const timeoutId = window.setTimeout(resolve, 250);
          resolveFlush = () => {
            window.clearTimeout(timeoutId);
            resolve();
          };
          workletNode.port.postMessage({ type: "stop" });
        });

        try {
          inputNode.disconnect(workletNode);
        } catch {
          // Ignore disconnect errors if source already disconnected
        }
        try {
          workletNode.disconnect();
          silentSink.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      }

      const merged = mergeChannelChunks(chunks, channelCount);
      const blob = createWavBlob(merged, context.sampleRate, bitDepth);
      const durationMs = context.sampleRate > 0 ? (totalFrames / context.sampleRate) * 1000 : 0;

      return {
        blob,
        sampleRate: context.sampleRate,
        channelCount,
        frameCount: totalFrames,
        durationMs,
        backend: "AudioWorklet",
      };
    },
  };
}

function createScriptProcessorRecorder(params: PcmWavTrackRecorderParams): PcmWavTrackRecorder {
  const { context, inputNode, channelCount, bitDepth, onBytes } = params;
  const legacyContext = context as AudioContext & {
    createScriptProcessor?: (bufferSize: number, inputChannels: number, outputChannels: number) => ScriptProcessorNode;
  };

  if (typeof legacyContext.createScriptProcessor !== "function") {
    throw new Error("Neither AudioWorklet nor ScriptProcessorNode is available for PCM WAV capture.");
  }

  const processor = legacyContext.createScriptProcessor(CHUNK_FRAMES, channelCount, channelCount);
  const silentSink = context.createGain();
  silentSink.gain.value = 0;

  const chunks: Float32Array[][] = [];
  let totalFrames = 0;
  let paused = false;
  let stopped = false;

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (paused || stopped) return;
    const inputBuffer = event.inputBuffer;
    const frameCount = inputBuffer.length;
    const copied: Float32Array[] = [];

    for (let ch = 0; ch < channelCount; ch += 1) {
      const sourceChannel = inputBuffer.getChannelData(Math.min(ch, inputBuffer.numberOfChannels - 1));
      copied.push(new Float32Array(sourceChannel));
    }

    chunks.push(copied);
    totalFrames += frameCount;
    onBytes(estimateWavByteSize(totalFrames, channelCount, bitDepth));
  };

  inputNode.connect(processor);
  processor.connect(silentSink);
  silentSink.connect(context.destination);

  return {
    backend: "ScriptProcessor fallback",
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    stop: async () => {
      if (!stopped) {
        stopped = true;
        processor.onaudioprocess = null;
        try {
          inputNode.disconnect(processor);
        } catch {
          // Ignore disconnect errors
        }
        try {
          processor.disconnect();
          silentSink.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      }

      const merged = mergeChannelChunks(chunks, channelCount);
      const blob = createWavBlob(merged, context.sampleRate, bitDepth);
      const durationMs = context.sampleRate > 0 ? (totalFrames / context.sampleRate) * 1000 : 0;

      return {
        blob,
        sampleRate: context.sampleRate,
        channelCount,
        frameCount: totalFrames,
        durationMs,
        backend: "ScriptProcessor fallback",
      };
    },
  };
}
