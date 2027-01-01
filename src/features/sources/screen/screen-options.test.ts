import { describe, expect, it } from "vitest";
import { splitDisplayStreamTracks, type StreamLike, type TrackLike } from "./display-split";
import { applyControllerFocusBehavior, buildScreenDisplayMediaOptions, DEFAULT_SCREEN_CAPTURE_OPTIONS } from "./screen-options";

describe("screen capture options & display stream splitting", () => {
  it("builds display media constraints reflecting audio preferences and focus behavior", () => {
    const withAudio = buildScreenDisplayMediaOptions({ ...DEFAULT_SCREEN_CAPTURE_OPTIONS, suppressLocalAudioPlayback: true, restrictOwnAudio: false });
    expect((withAudio.audio as Record<string, unknown>).suppressLocalAudioPlayback).toBe(true);
    expect((withAudio.audio as Record<string, unknown>).restrictOwnAudio).toBe(false);

    const withoutAudio = buildScreenDisplayMediaOptions({ ...DEFAULT_SCREEN_CAPTURE_OPTIONS, requestAudio: false });
    expect(withoutAudio.audio).toBe(false);
    expect(withoutAudio.systemAudio).toBe("exclude");

    let appliedBehavior = "";
    applyControllerFocusBehavior(
      {
        setFocusBehavior: (b) => {
          appliedBehavior = b;
        },
      },
      "no-focus-change",
    );
    expect(appliedBehavior).toBe("no-focus-change");
  });

  it("splits display streams into independent video and optional audio tracks", () => {
    const makeTrack = (id: string, label?: string): TrackLike => ({ id, label, stop() {} });
    const streamWithAudio: StreamLike = {
      getVideoTracks: () => [makeTrack("v1", "VS Code")],
      getAudioTracks: () => [makeTrack("a1", "VS Code")],
    };
    const split = splitDisplayStreamTracks(streamWithAudio, "window");
    expect(split.videoTrack.id).toBe("v1");
    expect(split.audioTrack?.id).toBe("a1");
    expect(split.audioLabel).not.toBe(split.screenLabel);

    const videoOnly: StreamLike = { getVideoTracks: () => [makeTrack("v2")], getAudioTracks: () => [] };
    const splitVideoOnly = splitDisplayStreamTracks(videoOnly, "monitor");
    expect(splitVideoOnly.audioTrack).toBeNull();
    expect(splitVideoOnly.audioLabel).toBeNull();

    const empty: StreamLike = { getVideoTracks: () => [], getAudioTracks: () => [] };
    expect(() => splitDisplayStreamTracks(empty, "monitor")).toThrow();
  });
});
