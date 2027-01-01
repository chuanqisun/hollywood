import { formatTransformSummary } from "./transform";
import type { SourceState } from "./types";

export function formatSourceSummary(s: SourceState): string {
  if (s.kind === "camera") {
    const res = s.width && s.height ? `${s.width}×${s.height}` : "—";
    const fps = s.frameRate ? `${s.frameRate}fps` : "—";
    const tx = formatTransformSummary(s.transform);
    const mode = s.transformMode === "baked" ? "baked" : "raw";
    const focus = s.controls.focusMode ? `foc:${s.controls.focusMode}` : "";
    const wb = typeof s.controls.colorTemperature === "number" ? `${s.controls.colorTemperature}K` : "";
    return [res, fps, `${s.droppedFrames} drop`, mode, tx !== "0°" ? `tx:${tx}` : "", focus, wb].filter(Boolean).join(" · ");
  }

  if (s.kind === "screen") {
    const res = s.width && s.height ? `${s.width}×${s.height}` : "—";
    const fps = s.frameRate ? `${s.frameRate}fps` : "—";
    const audio = s.hasAudioTrack ? `audio:${s.audioMode}` : "no audio";
    const tx = formatTransformSummary(s.transform);
    return [s.displaySurface, res, fps, audio, s.contentHint ? `hint:${s.contentHint}` : "", tx !== "0°" ? `tx:${tx}` : ""].filter(Boolean).join(" · ");
  }

  const peak = s.peakDb <= -95 ? "-∞ dB" : `${s.peakDb.toFixed(1)} dB`;
  const sr = s.sampleRate ? `${Math.round(s.sampleRate / 100) / 10}kHz` : "";
  const ch = `${s.channelCount}ch`;
  const flags: string[] = [];
  if (s.muted) flags.push("MUTED");
  if (s.kind === "mic") {
    if (s.dsp.noiseSuppression) flags.push("NR");
    if (s.dsp.echoCancellation !== "false") flags.push(`AEC:${s.dsp.echoCancellation}`);
    if (s.dsp.autoGainControl) flags.push("AGC");
    if (s.dsp.voiceIsolation) flags.push("VI");
  }
  if (s.clipCount > 0) flags.push(`${s.clipCount} clip`);
  return [peak, sr, ch, ...flags].filter(Boolean).join(" · ");
}
