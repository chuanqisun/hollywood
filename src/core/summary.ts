import { formatCameraModeLabel } from "./camera-constraints";
import { formatTransformSummary } from "./transform";
import type { SourceKind, SourceState } from "./types";

export function formatSourceKindLabel(kind: SourceKind): string {
  if (kind === "camera") return "Camera";
  if (kind === "screen") return "Screen";
  if (kind === "mic") return "Mic";
  return "System audio";
}

export interface SummaryToken {
  readonly text: string;
  readonly title?: string;
}

export function formatSourceSummaryTokens(s: SourceState): readonly SummaryToken[] {
  const tokens: SummaryToken[] = [];

  if (s.kind === "camera") {
    tokens.push({ text: s.width && s.height ? `${s.width}×${s.height}` : "—" });
    tokens.push({ text: s.frameRate ? `${s.frameRate} fps` : "—" });
    if (s.droppedFrames > 0) {
      tokens.push({ text: `${s.droppedFrames} dropped` });
    }
    if (s.transformMode === "baked") {
      tokens.push({ text: "Baked" });
    }
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push({ text: tx });
    if (s.pausePreviewOnRec) tokens.push({ text: "Preview paused on rec" });
    if (s.controls.focusMode) {
      tokens.push({ text: `Focus: ${formatCameraModeLabel(s.controls.focusMode).toLowerCase()}` });
    }
    if (typeof s.controls.colorTemperature === "number") {
      tokens.push({ text: `${s.controls.colorTemperature}K` });
    }
    return tokens;
  }

  if (s.kind === "screen") {
    tokens.push({ text: formatDisplaySurfaceLabel(s.displaySurface) });
    tokens.push({ text: s.width && s.height ? `${s.width}×${s.height}` : "—" });
    tokens.push({ text: s.frameRate ? `${s.frameRate} fps` : "—" });
    if (s.pausePreviewOnRec) tokens.push({ text: "Preview paused on rec" });
    if (s.contentHint) tokens.push({ text: `Optimize: ${s.contentHint}` });
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push({ text: tx });
    return tokens;
  }

  tokens.push({ text: s.peakDb <= -95 ? "-∞ dB" : `${s.peakDb.toFixed(1)} dB` });
  if (s.sampleRate) {
    tokens.push({ text: `${Math.round(s.sampleRate / 100) / 10} kHz` });
  }
  tokens.push({ text: s.channelCount === 1 ? "Mono" : s.channelCount === 2 ? "Stereo" : `${s.channelCount} ch` });
  tokens.push({
    text: s.audioEngine === "media-recorder" ? "Compressed" : s.audioEngine === "wav-32f" ? "WAV 32-bit" : "WAV 16-bit",
  });
  if (s.muted) tokens.push({ text: "Muted" });
  if (s.kind === "mic") {
    if (s.dsp.noiseSuppression) tokens.push({ text: "Noise filter" });
    if (s.dsp.echoCancellation !== "false") {
      tokens.push({ text: "Echo cancel" });
    }
    if (s.dsp.autoGainControl) tokens.push({ text: "Auto gain" });
    if (s.dsp.voiceIsolation) tokens.push({ text: "Voice isolation" });
  }
  if (s.clipCount > 0) tokens.push({ text: `${s.clipCount} clip` });
  return tokens;
}

export function formatSourceSummary(s: SourceState): string {
  return formatSourceSummaryTokens(s)
    .map((t) => t.text)
    .join(" · ");
}

function formatDisplaySurfaceLabel(surface: string): string {
  if (surface === "monitor") return "Monitor";
  if (surface === "window") return "Window";
  if (surface === "browser") return "Tab";
  return surface ? surface.charAt(0).toUpperCase() + surface.slice(1) : "Screen";
}
