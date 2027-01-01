import { describe, expect, it } from "vitest";
import {
  buildSessionManifest,
  buildStemFilename,
  createSessionId,
  extensionForRecording,
  formatBytes,
  formatDuration,
  sanitizeFilenamePart,
  serializeSessionManifest,
} from "./session-manifest";
import type { RecordingStem } from "./types";

describe("session-manifest", () => {
  it("sanitizes unsafe characters, path separators, and empty inputs cleanly", () => {
    expect(sanitizeFilenamePart("  My USB Mic (Left / Right)  ")).toBe("my-usb-mic-left-right");
    expect(sanitizeFilenamePart("../../etc/passwd")).toBe("etc-passwd");
    expect(sanitizeFilenamePart("...---...")).toBe("track");
    expect(sanitizeFilenamePart("", "mic")).toBe("mic");
    expect(sanitizeFilenamePart("a".repeat(80)).length).toBeLessThanOrEqual(48);
  });

  it("maps engine and MIME types to appropriate audio file extensions", () => {
    expect(extensionForRecording("pcm-wav", "audio/wav")).toBe("wav");
    expect(extensionForRecording("media-recorder", "audio/webm;codecs=opus")).toBe("webm");
    expect(extensionForRecording("media-recorder", "audio/ogg;codecs=opus")).toBe("ogg");
    expect(extensionForRecording("media-recorder", "audio/mp4;codecs=mp4a.40.2")).toBe("m4a");
  });

  it("builds deterministic, human-readable stem filenames", () => {
    const file = buildStemFilename({
      sessionId: "rec-20261231-215000-ab12",
      index: 0,
      sourceLabel: "Shure SM7B (Voice)",
      sourceKind: "mic",
      engine: "pcm-wav",
      mimeType: "audio/wav",
    });

    expect(file).toBe("rec-20261231-215000-ab12__01-mic-shure-sm7b-voice.wav");
  });

  it("creates timestamped session IDs", () => {
    const date = new Date(2026, 11, 31, 9, 5, 3);
    expect(createSessionId(date, "xy9z")).toBe("rec-20261231-090503-xy9z");
  });

  it("builds and serializes valid session manifest JSON linking parallel stems", () => {
    const stem: RecordingStem = {
      id: "rec-1-stem-1",
      sessionId: "rec-1",
      sourceId: "mic-1",
      sourceLabel: "Host Mic",
      sourceKind: "mic",
      fileName: "rec-1__01-mic-host-mic.wav",
      mimeType: "audio/wav",
      engine: "pcm-wav",
      sizeBytes: 96044,
      durationMs: 1000,
      startedAtIso: "2026-12-31T21:50:00.000Z",
      startedAtPerfMs: 1234.5,
      stoppedAtIso: "2026-12-31T21:50:01.000Z",
      sampleRate: 48000,
      channelCount: 1,
      bitDepth: 16,
      audioBitsPerSecond: null,
      recordProcessed: false,
      gainAtStart: 1,
      trackSettings: { sampleRate: 48000, channelCount: 1 },
      blob: new Blob(["test"], { type: "audio/wav" }),
      objectUrl: "blob:fake-url",
      savedToDirectory: false,
      directoryWriteError: null,
    };

    const manifest = buildSessionManifest({
      sessionId: "rec-1",
      startedAtIso: "2026-12-31T21:50:00.000Z",
      startedAtPerfMs: 1234.0,
      stoppedAtIso: "2026-12-31T21:50:01.000Z",
      durationMs: 1000,
      engine: "pcm-wav",
      stems: [stem],
    });

    const json = serializeSessionManifest(manifest);
    const parsed = JSON.parse(json) as Record<string, unknown>;

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.sessionId).toBe("rec-1");
    expect(parsed.stemCount).toBe(1);
    expect(parsed.startedAtPerfMs).toBe(1234.0);
    const parsedStems = parsed.stems as Array<Record<string, unknown>>;
    expect(parsedStems).toHaveLength(1);
    expect(parsedStems[0].fileName).toBe("rec-1__01-mic-host-mic.wav");
    expect(parsedStems[0].blob).toBeUndefined();
    expect(parsedStems[0].objectUrl).toBeUndefined();
  });

  it("formats durations and byte counts cleanly", () => {
    expect(formatDuration(0)).toBe("00:00.0");
    expect(formatDuration(65432)).toBe("01:05.4");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.00 MB");
  });
});
