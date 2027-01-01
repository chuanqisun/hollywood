import { BehaviorSubject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { createVideoBinding, type VideoElementLike } from "./video-binding";

function makeMockVideo(): VideoElementLike & { playCalls: number; pauseCalls: number } {
  const el = {
    srcObject: null as MediaProvider | null,
    playCalls: 0,
    pauseCalls: 0,
    play: vi.fn(() => {
      el.playCalls += 1;
      return Promise.resolve();
    }),
    pause: vi.fn(() => {
      el.pauseCalls += 1;
    }),
  };
  return el;
}

describe("createVideoBinding", () => {
  it("attaches stream and plays immediately when element mounts AFTER effect subscribes (fixes blank initial & enlarged views)", () => {
    const stream1 = { id: "s1" } as unknown as MediaStream;
    const stream$ = new BehaviorSubject(stream1);
    const paused$ = new BehaviorSubject(false);

    const binding = createVideoBinding(stream$, paused$);
    // Simulate withEffect subscribing BEFORE Lit commits the <video> element to DOM
    const sub = binding.effect$.subscribe();

    const video = makeMockVideo();
    // Lit ref callback fires immediately on DOM commit
    binding.attach(video);

    expect(video.srcObject).toBe(stream1);
    expect(video.playCalls).toBe(1);

    sub.unsubscribe();
  });

  it("detaches srcObject on pause/expand and reattaches cleanly on resume/collapse and stream hot-swap", () => {
    const stream1 = { id: "s1" } as unknown as MediaStream;
    const stream2 = { id: "s2" } as unknown as MediaStream;
    const stream$ = new BehaviorSubject(stream1);
    const paused$ = new BehaviorSubject(false);

    const binding = createVideoBinding(stream$, paused$);
    const sub = binding.effect$.subscribe();
    const video = makeMockVideo();
    binding.attach(video);

    expect(video.srcObject).toBe(stream1);

    // Pause (e.g. row expanded or pausePreviewOnRec active during recording)
    paused$.next(true);
    expect(video.pauseCalls).toBe(1);
    expect(video.srcObject).toBeNull();

    // Hot-swap stream while paused -> should stay detached until resumed
    stream$.next(stream2);
    expect(video.srcObject).toBeNull();

    // Resume -> attaches the NEW stream2 and plays
    paused$.next(false);
    expect(video.srcObject).toBe(stream2);
    expect(video.playCalls).toBe(2);

    // Unmount -> Lit calls attach(undefined) -> pauses and clears srcObject
    binding.attach(undefined);
    expect(video.pauseCalls).toBe(2);
    expect(video.srcObject).toBeNull();

    sub.unsubscribe();
  });
});
