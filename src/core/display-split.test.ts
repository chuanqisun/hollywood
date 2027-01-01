import { describe, expect, it, vi } from "vitest";
import { splitDisplayStreamTracks, type TrackLike } from "./display-split";

function makeTrack(id: string, label: string): TrackLike & { stopped: boolean } {
  const track = {
    id,
    label,
    stopped: false,
    stop: vi.fn(() => {
      track.stopped = true;
    }),
  };
  return track;
}

describe("splitDisplayStreamTracks", () => {
  it("splits a tab capture with audio into independent video and audio tracks", () => {
    const vTrack = makeTrack("v1", "YouTube — Demo Tab");
    const aTrack = makeTrack("a1", "YouTube — Demo Tab");
    const result = splitDisplayStreamTracks(
      {
        getVideoTracks: () => [vTrack],
        getAudioTracks: () => [aTrack],
      },
      "browser",
    );

    expect(result.videoTrack).toBe(vTrack);
    expect(result.audioTrack).toBe(aTrack);
    expect(result.screenLabel).toBe("YouTube — Demo Tab");
    expect(result.audioLabel).toBe("YouTube — Demo Tab (Audio)");

    // Deleting the screen item stops ONLY the video track, keeping audio alive as an audio-only recorder
    result.videoTrack.stop();
    expect(vTrack.stopped).toBe(true);
    expect(aTrack.stopped).toBe(false);
  });

  it("returns null audioTrack when user shares a screen/window without audio", () => {
    const vTrack = makeTrack("v1", "Monitor 1");
    const result = splitDisplayStreamTracks(
      {
        getVideoTracks: () => [vTrack],
        getAudioTracks: () => [],
      },
      "monitor",
    );

    expect(result.videoTrack).toBe(vTrack);
    expect(result.audioTrack).toBeNull();
    expect(result.screenLabel).toBe("Monitor 1");
    expect(result.audioLabel).toBeNull();
  });

  it("preserves distinct system audio label when different from screen label", () => {
    const vTrack = makeTrack("v1", "Screen 1");
    const aTrack = makeTrack("a1", "System Audio");
    const result = splitDisplayStreamTracks(
      {
        getVideoTracks: () => [vTrack],
        getAudioTracks: () => [aTrack],
      },
      "monitor",
    );

    expect(result.audioLabel).toBe("System Audio");
  });

  it("throws when display stream contains no video track", () => {
    expect(() =>
      splitDisplayStreamTracks(
        {
          getVideoTracks: () => [],
          getAudioTracks: () => [],
        },
        "window",
      ),
    ).toThrow(/no video track/i);
  });
});
