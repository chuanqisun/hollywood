import { formatTransformSummary } from "./transform";
import type { SourceState } from "./types";

export interface SummaryToken {
  readonly text: string;
  readonly title?: string;
}

export function formatSourceSummaryTokens(s: SourceState): readonly SummaryToken[] {
  const tokens: SummaryToken[] = [];

  if (s.kind === "camera") {
    tokens.push({ text: s.width && s.height ? `${s.width}×${s.height}` : "—", title: "Current video dimensions (width × height in pixels)" });
    tokens.push({ text: s.frameRate ? `${s.frameRate} fps` : "—", title: "Frames Per Second" });
    tokens.push({ text: `${s.droppedFrames} drop`, title: "Dropped preview video frames" });
    tokens.push(
      s.transformMode === "baked"
        ? { text: "baked", title: "Flip/rotation is baked into recorded frames via canvas" }
        : { text: "raw", title: "Unmodified sensor stream recorded directly (transform saved as metadata)" },
    );
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push({ text: `tx:${tx}`, title: "Preview transform (H = Flip Horizontally, V = Flip Vertically, rotation degrees)" });
    if (s.pausePreviewOnRec) tokens.push({ text: "preview off on rec", title: "Preview playback pauses during recording to save CPU/GPU" });
    if (s.controls.focusMode) tokens.push({ text: `focus:${s.controls.focusMode}`, title: "Camera focus mode" });
    if (typeof s.controls.colorTemperature === "number") {
      tokens.push({ text: `${s.controls.colorTemperature}K`, title: "White balance color temperature in Kelvin" });
    }
    return tokens;
  }

  if (s.kind === "screen") {
    tokens.push({ text: s.displaySurface, title: "Captured display surface type" });
    tokens.push({ text: s.width && s.height ? `${s.width}×${s.height}` : "—", title: "Current capture dimensions (width × height in pixels)" });
    tokens.push({ text: s.frameRate ? `${s.frameRate} fps` : "—", title: "Frames Per Second" });
    tokens.push(
      s.hasAudioTrack
        ? { text: `audio:${s.audioMode}`, title: "How captured screen audio is recorded (split files, muxed, or dropped)" }
        : { text: "no audio" },
    );
    if (s.pausePreviewOnRec) tokens.push({ text: "preview off on rec", title: "Preview playback pauses during recording to save CPU/GPU" });
    if (s.contentHint) tokens.push({ text: `hint:${s.contentHint}`, title: "Video encoder optimization hint" });
    const tx = formatTransformSummary(s.transform);
    if (tx !== "0°") tokens.push({ text: `tx:${tx}`, title: "Preview transform (H = Flip Horizontally, V = Flip Vertically, rotation degrees)" });
    return tokens;
  }

  tokens.push({
    text: s.peakDb <= -95 ? "-∞ dBFS" : `${s.peakDb.toFixed(1)} dBFS`,
    title: "Peak loudness in Decibels relative to Full Scale (0 dBFS is clipping ceiling)",
  });
  if (s.sampleRate) {
    tokens.push({ text: `${Math.round(s.sampleRate / 100) / 10} kHz`, title: "Audio sample rate in kilohertz" });
  }
  tokens.push({ text: `${s.channelCount}ch`, title: s.channelCount === 1 ? "Mono (1 audio channel)" : `${s.channelCount} audio channels` });
  tokens.push({
    text: s.audioEngine === "media-recorder" ? "compressed" : s.audioEngine === "wav-32f" ? "WAV 32f" : "WAV 16b",
    title:
      s.audioEngine === "media-recorder" ? "Compressed audio via MediaRecorder" : "Waveform Audio File Format (uncompressed lossless Pulse-Code Modulation)",
  });
  if (s.muted) tokens.push({ text: "MUTED" });
  if (s.kind === "mic") {
    if (s.dsp.noiseSuppression) tokens.push({ text: "NR", title: "Noise Reduction / Noise Suppression enabled" });
    if (s.dsp.echoCancellation !== "false") {
      tokens.push({ text: `AEC:${s.dsp.echoCancellation}`, title: "Acoustic Echo Cancellation mode" });
    }
    if (s.dsp.autoGainControl) tokens.push({ text: "AGC", title: "Automatic Gain Control enabled" });
    if (s.dsp.voiceIsolation) tokens.push({ text: "VI", title: "Voice Isolation enabled" });
  }
  if (s.clipCount > 0) tokens.push({ text: `${s.clipCount} clip`, title: "Number of clipped peak samples reaching 0 dBFS" });
  return tokens;
}

export function formatSourceSummary(s: SourceState): string {
  return formatSourceSummaryTokens(s)
    .map((t) => t.text)
    .join(" · ");
}
