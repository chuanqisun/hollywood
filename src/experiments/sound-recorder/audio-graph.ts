import type { SinkIdCapable, SourceAudioGraph } from "./types";

let sharedAudioContext: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    const AudioContextCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      throw new Error("AudioContext is not supported in this browser.");
    }
    sharedAudioContext = new AudioContextCtor();
  }
  return sharedAudioContext;
}

export async function ensureAudioContextRunning(context: AudioContext): Promise<void> {
  if (context.state === "suspended") {
    await context.resume();
  }
}

export async function applyElementSinkId(element: HTMLMediaElement, sinkId: string): Promise<string | null> {
  const target = element as unknown as SinkIdCapable;
  if (typeof target.setSinkId !== "function") {
    return sinkId ? "Output sink routing (setSinkId) is not supported in this browser." : null;
  }

  try {
    await target.setSinkId(sinkId);
    return null;
  } catch (error) {
    return `setSinkId failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function createSourceAudioGraph(audioStream: MediaStream, initialGain = 1): SourceAudioGraph {
  const context = getSharedAudioContext();
  void ensureAudioContextRunning(context).catch(() => {});

  const sourceNode = context.createMediaStreamSource(audioStream);
  const gainNode = context.createGain();
  gainNode.gain.value = clampGain(initialGain);

  const analyserNode = context.createAnalyser();
  analyserNode.fftSize = 2048;
  analyserNode.smoothingTimeConstant = 0.2;

  const processedDestination = context.createMediaStreamDestination();

  sourceNode.connect(gainNode);
  gainNode.connect(analyserNode);
  gainNode.connect(processedDestination);

  const monitorElement: HTMLAudioElement = document.createElement("audio");
  monitorElement.autoplay = true;
  monitorElement.muted = true;

  let monitoringActive = false;
  let currentSinkId = "";
  let disposed = false;

  const setGain = (gain: number): void => {
    if (disposed) return;
    const safeGain = clampGain(gain);
    gainNode.gain.setTargetAtTime(safeGain, context.currentTime, 0.01);
  };

  const setMonitorSinkId = async (sinkId: string): Promise<string | null> => {
    currentSinkId = sinkId;
    if (disposed || !monitoringActive) return null;
    return applyElementSinkId(monitorElement, sinkId);
  };

  const setMonitoring = async (enabled: boolean, sinkId: string): Promise<string | null> => {
    currentSinkId = sinkId;
    if (disposed) return null;
    monitoringActive = enabled;

    if (!enabled) {
      monitorElement.pause();
      monitorElement.muted = true;
      monitorElement.srcObject = null;
      return null;
    }

    try {
      await ensureAudioContextRunning(context);
      monitorElement.srcObject = processedDestination.stream;
      monitorElement.muted = false;
      const sinkError = await applyElementSinkId(monitorElement, currentSinkId);
      await monitorElement.play();
      return sinkError;
    } catch (error) {
      return `Monitor playback failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    monitoringActive = false;

    try {
      monitorElement.pause();
      monitorElement.srcObject = null;
    } catch {
      // Ignore media element cleanup failures
    }

    try {
      sourceNode.disconnect();
      gainNode.disconnect();
      analyserNode.disconnect();
      processedDestination.disconnect();
    } catch {
      // Ignore Web Audio disconnect errors
    }
  };

  return {
    context,
    sourceNode,
    gainNode,
    analyserNode,
    processedDestination,
    processedStream: processedDestination.stream,
    setGain,
    setMonitoring,
    setMonitorSinkId,
    dispose,
  };
}

function clampGain(gain: number): number {
  if (!Number.isFinite(gain)) return 1;
  return Math.max(0, Math.min(3, gain));
}
