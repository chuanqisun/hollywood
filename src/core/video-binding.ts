import { BehaviorSubject, combineLatest, tap, type Observable } from "rxjs";

export interface VideoElementLike {
  srcObject: MediaProvider | null;
  play(): Promise<void> | void;
  pause(): void;
}

export interface VideoBinding {
  readonly element$: BehaviorSubject<VideoElementLike | null>;
  readonly effect$: Observable<unknown>;
  attach(el: VideoElementLike | null | undefined): void;
}

/**
 * Reactive controller that binds a `MediaStream` observable and a `paused$` flag
 * to a `<video>` element via a ref callback so mounting, expanding/collapsing,
 * stream hot-swapping, and pause-on-record transitions never race with DOM creation.
 */
export function createVideoBinding(stream$: Observable<MediaStream>, paused$: Observable<boolean>): VideoBinding {
  const element$ = new BehaviorSubject<VideoElementLike | null>(null);

  const attach = (el: VideoElementLike | null | undefined): void => {
    const next = el ?? null;
    const prev = element$.value;
    if (prev && prev !== next) {
      prev.pause();
      if (prev.srcObject !== null) prev.srcObject = null;
    }
    if (prev !== next) {
      element$.next(next);
    }
  };

  const effect$ = combineLatest([element$, stream$, paused$]).pipe(
    tap(([el, stream, paused]) => {
      if (!el) return;
      if (paused) {
        if (el.srcObject !== null) {
          el.pause();
          el.srcObject = null;
        }
      } else {
        if (el.srcObject !== stream) el.srcObject = stream;
        void Promise.resolve(el.play()).catch(() => {});
      }
    }),
  );

  return { element$, effect$, attach };
}
