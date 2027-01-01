import type { StemRecorderCallbacks, StemRecorderInstance } from "../core/parallel-recorder";
import type { AudioMeterReading } from "../core/types";
import { computeAudioMeter, encodeWavPcm, estimateWavBytes, type WavBitDepth } from "../core/wav-encoder";

const PCM_WORKLET_NAME = "recorder-pcm-capture";

const PCM_WORKLET_SOURCE = `
class RecorderPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.paused = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === "pause") this.paused = Boolean(event.data.value);
    };
  }
  process(inputs) {
    if (this.paused) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channels = [];
    const transfers = [];
    for (let i = 0; i < input.length; i += 1) {
      const copy = new Float32Array(input[i]);
      channels.push(copy);
      transfers.push(copy.buffer);
    }
    this.port.postMessage({ type: "pcm", channels }, transfers);
    return true;
  }
}
registerProcessor("${PCM_WORKLET_NAME}", RecorderPcmCapture);
`;

export interface AudioChannelBranch {
  readonly sourceId: string;
  readonly processedStream: MediaStream;
  setGain(gain: number, muted: boolean): void;
  setMonitor(enabled: boolean, sinkId: string): Promise<void>;
  sampleMeter(): AudioMeterReading;
  getWaveformSamples(target: Float32Array): void;
  dispose(): void;
}

export interface AudioEngine {
  getContext(): AudioContext;
  attachBranch(sourceId: string, stream: MediaStream, initialGain: number, muted: boolean): AudioChannelBranch;
  getBranch(sourceId: string): AudioChannelBranch | undefined;
  detachBranch(sourceId: string): void;
  createWavRecorder(stream: MediaStream, bitDepth: WavBitDepth, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance>;
  dispose(): void;
}

export function createAudioEngine(): AudioEngine {
  let ctx: AudioContext | null = null;
  let workletLoaded = false;
  let workletBlobUrl: string | null = null;
  const branches = new Map<string, AudioChannelBranch>();

  const getContext = (): AudioContext => {
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioContext();
      workletLoaded = false;
    }
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  };

  const ensureWorkletLoaded = async (audioCtx: AudioContext): Promise<boolean> => {
    if (workletLoaded) return true;
    if (!audioCtx.audioWorklet || typeof audioCtx.audioWorklet.addModule !== "function") return false;
    try {
      if (!workletBlobUrl) {
        workletBlobUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" }));
      }
      await audioCtx.audioWorklet.addModule(workletBlobUrl);
      workletLoaded = true;
      return true;
    } catch {
      return false;
    }
  };

  const attachBranch = (sourceId: string, stream: MediaStream, initialGain: number, muted: boolean): AudioChannelBranch => {
    detachBranch(sourceId);
    const audioCtx = getContext();
    const sourceNode = audioCtx.createMediaStreamSource(stream);
    const gainNode = audioCtx.createGain();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.25;
    const processedDest = audioCtx.createMediaStreamDestination();

    gainNode.gain.value = muted ? 0 : Math.max(0, initialGain);
    sourceNode.connect(gainNode);
    gainNode.connect(analyser);
    gainNode.connect(processedDest);

    const meterBuffer = new Float32Array(analyser.fftSize);
    let monitorEl: HTMLAudioElement | null = null;

    const branch: AudioChannelBranch = {
      sourceId,
      processedStream: processedDest.stream,
      setGain(gain: number, isMuted: boolean) {
        const clamped = isMuted ? 0 : Math.max(0, Math.min(3, gain));
        gainNode.gain.setTargetAtTime(clamped, audioCtx.currentTime, 0.015);
      },
      async setMonitor(enabled: boolean, sinkId: string) {
        if (!enabled) {
          if (monitorEl) {
            monitorEl.pause();
            monitorEl.srcObject = null;
            monitorEl = null;
          }
          return;
        }
        if (!monitorEl) {
          monitorEl = document.createElement("audio");
          monitorEl.autoplay = true;
          monitorEl.srcObject = processedDest.stream;
        }
        const sinkable = monitorEl as unknown as { setSinkId?: (id: string) => Promise<void> };
        if (sinkId && typeof sinkable.setSinkId === "function") {
          try {
            await sinkable.setSinkId(sinkId);
          } catch {
            // Non-fatal if device unavailable
          }
        }
        try {
          await monitorEl.play();
        } catch {
          // Ignore autoplay restriction
        }
      },
      sampleMeter(): AudioMeterReading {
        analyser.getFloatTimeDomainData(meterBuffer);
        return computeAudioMeter(meterBuffer);
      },
      getWaveformSamples(target: Float32Array): void {
        analyser.getFloatTimeDomainData(target as Float32Array<ArrayBuffer>);
      },
      dispose() {
        if (monitorEl) {
          monitorEl.pause();
          monitorEl.srcObject = null;
          monitorEl = null;
        }
        try {
          sourceNode.disconnect();
          gainNode.disconnect();
          analyser.disconnect();
        } catch {
          // ignore
        }
      },
    };

    branches.set(sourceId, branch);
    return branch;
  };

  const getBranch = (sourceId: string): AudioChannelBranch | undefined => branches.get(sourceId);

  const detachBranch = (sourceId: string): void => {
    const existing = branches.get(sourceId);
    if (existing) {
      existing.dispose();
      branches.delete(sourceId);
    }
  };

  const createWavRecorder = async (stream: MediaStream, bitDepth: WavBitDepth, callbacks: StemRecorderCallbacks): Promise<StemRecorderInstance> => {
    const audioCtx = getContext();
    const audioTrack = stream.getAudioTracks()[0];
    const trackSettings = audioTrack?.getSettings?.();
    const channelCount = Math.max(1, Math.min(2, trackSettings?.channelCount ?? 1));
    const sampleRate = audioCtx.sampleRate;

    const channelChunks: Float32Array[][] = Array.from({ length: channelCount }, () => []);
    let totalFrames = 0;
    let active = false;
    let paused = false;
    let lastProgressReport = 0;

    const sourceNode = audioCtx.createMediaStreamSource(stream);
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;

    let workletNode: AudioWorkletNode | null = null;
    let scriptNode: ScriptProcessorNode | null = null;

    const pushChannels = (channels: readonly Float32Array[]): void => {
      if (!active || paused || channels.length === 0) return;
      const frames = channels[0].length;
      for (let ch = 0; ch < channelCount; ch += 1) {
        const src = channels[ch] ?? channels[0];
        channelChunks[ch].push(src);
      }
      totalFrames += frames;
      const now = performance.now();
      if (now - lastProgressReport >= 250) {
        lastProgressReport = now;
        callbacks.onProgressBytes(estimateWavBytes(totalFrames, channelCount, bitDepth));
      }
    };

    const canUseWorklet = await ensureWorkletLoaded(audioCtx);
    if (canUseWorklet) {
      workletNode = new AudioWorkletNode(audioCtx, PCM_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount,
      });
      workletNode.port.onmessage = (event: MessageEvent<{ type?: string; channels?: Float32Array[] }>) => {
        if (event.data?.type === "pcm" && event.data.channels) {
          pushChannels(event.data.channels);
        }
      };
      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
    } else {
      scriptNode = audioCtx.createScriptProcessor(4096, channelCount, channelCount);
      scriptNode.onaudioprocess = (event) => {
        if (!active || paused) return;
        const captured: Float32Array[] = [];
        for (let ch = 0; ch < channelCount; ch += 1) {
          const inputIdx = Math.min(ch, event.inputBuffer.numberOfChannels - 1);
          captured.push(new Float32Array(event.inputBuffer.getChannelData(inputIdx)));
        }
        pushChannels(captured);
      };
      sourceNode.connect(scriptNode);
      scriptNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
    }

    return {
      start() {
        active = true;
        paused = false;
        workletNode?.port.postMessage({ type: "pause", value: false });
      },
      pause() {
        paused = true;
        workletNode?.port.postMessage({ type: "pause", value: true });
      },
      resume() {
        paused = false;
        workletNode?.port.postMessage({ type: "pause", value: false });
      },
      async stop() {
        active = false;
        paused = true;
        try {
          sourceNode.disconnect();
          workletNode?.disconnect();
          if (scriptNode) {
            scriptNode.onaudioprocess = null;
            scriptNode.disconnect();
          }
          silentGain.disconnect();
        } catch {
          // ignore
        }

        const wavBuffer = encodeWavPcm(channelChunks, sampleRate, bitDepth);
        const blob = new Blob([wavBuffer], { type: "audio/wav" });
        callbacks.onProgressBytes(blob.size);
        return {
          blob,
          sizeBytes: blob.size,
          mimeType: "audio/wav",
          sampleRate,
          channelCount,
        };
      },
    };
  };

  const dispose = (): void => {
    for (const branch of branches.values()) {
      branch.dispose();
    }
    branches.clear();
    if (workletBlobUrl) {
      URL.revokeObjectURL(workletBlobUrl);
      workletBlobUrl = null;
    }
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => {});
    }
    ctx = null;
  };

  return {
    getContext,
    attachBranch,
    getBranch,
    detachBranch,
    createWavRecorder,
    dispose,
  };
}
