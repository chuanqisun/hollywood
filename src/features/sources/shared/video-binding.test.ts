import { BehaviorSubject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { createVideoBinding, type VideoElementLike } from "./video-binding";

function makeFakeVideo(): VideoElementLike & { playCalls: number; pauseCalls: number } {
  const el = {
    srcObject: null as MediaProvider | null,
    playCalls: 0,
    pauseCalls: 0,
    play() {
      el.playCalls += 1;
      return Promise.resolve();
    },
    pause() {
      el.pauseCalls += 1;
    },
  };
  return el;
}

describe("video-binding", () => {
  it("binds stream after mount, handles pause/resume and hot-swap, and detaches cleanly", () => {
    const stream1 = { id: "s1" } as unknown as MediaStream;
    const stream2 = { id: "s2" } as unknown as MediaStream;
    const stream$ = new BehaviorSubject(stream1);
    const paused$ = new BehaviorSubject(false);
    const binding = createVideoBinding(stream$, paused$);

    const sub = binding.effect$.subscribe();
    const video = makeFakeVideo();
    binding.attach(video);
    expect(video.srcObject).toBe(stream1);
    expect(video.playCalls).toBe(1);

    paused$.next(true);
    expect(video.srcObject).toBeNull();
    expect(video.pauseCalls).toBe(1);

    paused$.next(false);
    expect(video.srcObject).toBe(stream1);
    expect(video.playCalls).toBe(2);

    stream$.next(stream2);
    expect(video.srcObject).toBe(stream2);

    const nextVideo = makeFakeVideo();
    binding.attach(nextVideo);
    expect(video.srcObject).toBeNull();
    expect(nextVideo.srcObject).toBe(stream2);

    binding.attach(null);
    expect(nextVideo.srcObject).toBeNull();
    sub.unsubscribe();
    vi.restoreAllMocks();
  });
});
