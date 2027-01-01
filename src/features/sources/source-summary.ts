import type { SourceKind } from "../../shared/media-types";
import { formatCameraModeLabel } from "./camera/camera-constraints";
import { formatTransformSummary } from "./shared/transform";
import type { AudioLiveTelemetry, SourceState, VisualLiveTelemetry } from "./types";

export function formatSourceKindLabel(kind: SourceKind): string {
  if (kind === "camera") return "Camera";
  if (kind === "screen") return "Screen";
  if (kind === "mic") return "Mic";
  return "System audio";
}

export function formatSourceSummary(s: SourceState, telemetry?: VisualLiveTelemetry, meter?: AudioLiveTelemetry): string {
  const tokens: string[] = [];

  if (s.kind === "camera") {
    const w = telemetry?.width || s.width;
    const h = telemetry?.height || s.height;
    const dropped = telemetry?.droppedFrames ?? 0;
    tokens.push(w && h ? `${w}×${h}` : "—");
    tokens.push(s.frameRate ? `${s.frameRate} fps` : "—");
    if (dropped > 0) tokens.push(`${dropped} dropped`);
    if (s.transformMode === "baked") tokens.push("Baked");
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push(tx);
    if (s.pausePreviewOnRec) tokens.push("Preview paused on rec");
    if (s.controls.focusMode) tokens.push(`Focus: ${formatCameraModeLabel(s.controls.focusMode).toLowerCase()}`);
    if (typeof s.controls.colorTemperature === "number") tokens.push(`${s.controls.colorTemperature}K`);
    return tokens.join(" · ");
  }

  if (s.kind === "screen") {
    const w = telemetry?.width || s.width;
    const h = telemetry?.height || s.height;
    tokens.push(formatDisplaySurfaceLabel(s.displaySurface));
    tokens.push(w && h ? `${w}×${h}` : "—");
    tokens.push(s.frameRate ? `${s.frameRate} fps` : "—");
    if (s.pausePreviewOnRec) tokens.push("Preview paused on rec");
    if (s.contentHint) tokens.push(`Optimize: ${s.contentHint}`);
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push(tx);
    return tokens.join(" · ");
  }

  const peakDb = meter?.peakDb ?? -96;
  const clips = meter?.clipCount ?? 0;
  tokens.push(peakDb <= -95 ? "-∞ dB" : `${peakDb.toFixed(1)} dB`);
  if (s.sampleRate) tokens.push(`${Math.round(s.sampleRate / 100) / 10} kHz`);
  tokens.push(s.channelCount === 1 ? "Mono" : s.channelCount === 2 ? "Stereo" : `${s.channelCount} ch`);
  tokens.push(s.audioEngine === "media-recorder" ? "Compressed" : s.audioEngine === "wav-32f" ? "WAV 32-bit" : "WAV 16-bit");
  if (s.muted) tokens.push("Muted");
  if (s.kind === "mic") {
    if (s.dsp.noiseSuppression) tokens.push("Noise filter");
    if (s.dsp.echoCancellation !== "false") tokens.push("Echo cancel");
    if (s.dsp.autoGainControl) tokens.push("Auto gain");
    if (s.dsp.voiceIsolation) tokens.push("Voice isolation");
  }
  if (clips > 0) tokens.push(`${clips} clip`);
  return tokens.join(" · ");
}

function formatDisplaySurfaceLabel(surface: string): string {
  if (surface === "monitor") return "Monitor";
  if (surface === "window") return "Window";
  if (surface === "browser") return "Tab";
  return surface ? surface.charAt(0).toUpperCase() + surface.slice(1) : "Screen";
}
