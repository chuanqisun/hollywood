import { html, noChange } from "lit-html";
import { PartType } from "lit-html/directive.js";
import { getDirectiveClass, isDirectiveResult } from "lit-html/directive-helpers.js";
import { BehaviorSubject, Observable, Subject, of, tap } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { observe, withEffect } from "./observe";

type TestableAsyncDirective = {
  isConnected: boolean;
  render(...props: unknown[]): unknown;
  setValue(value: unknown): void;
  disconnected(): void;
  reconnected(): void;
};

/**
 * Simulates a Lit ChildPart hosting an AsyncDirective without a DOM.
 * Mirrors Lit's exact lifecycle: sets `isConnected` before invoking
 * `disconnected()` / `reconnected()`, captures `render()` return values,
 * and records all asynchronous `setValue()` calls.
 */
function createObserveSlot(options?: { connected?: boolean }) {
  let instance: TestableAsyncDirective | undefined;
  let isConnected = options?.connected ?? true;
  let currentValue: unknown = noChange;
  const setValueCalls: unknown[] = [];

  return {
    get currentValue() {
      return currentValue;
    },
    get setValueCalls() {
      return setValueCalls;
    },
    render(directiveResult: unknown): unknown {
      expect(isDirectiveResult(directiveResult)).toBe(true);
      const DirectiveCtor = getDirectiveClass(directiveResult);
      expect(DirectiveCtor).toBeDefined();

      if (!instance || instance.constructor !== DirectiveCtor) {
        instance = new DirectiveCtor!({ type: PartType.CHILD }) as unknown as TestableAsyncDirective;
        instance.isConnected = isConnected;
        instance.setValue = (value: unknown) => {
          setValueCalls.push(value);
          currentValue = value;
        };
      }

      const { values } = directiveResult as { values: unknown[] };
      const returned = instance.render(...values);
      if (returned !== noChange) {
        currentValue = returned;
      }
      return returned;
    },
    disconnect() {
      isConnected = false;
      if (instance && instance.isConnected) {
        instance.isConnected = false;
        instance.disconnected();
      }
    },
    reconnect() {
      isConnected = true;
      if (instance && !instance.isConnected) {
        instance.isConnected = true;
        instance.reconnected();
      }
    },
  };
}

function track<T>(source$: Observable<T>) {
  let active = 0;
  let subscribes = 0;
  const observable$ = new Observable<T>((subscriber) => {
    active += 1;
    subscribes += 1;
    const sub = source$.subscribe(subscriber);
    return () => {
      active -= 1;
      sub.unsubscribe();
    };
  });
  return {
    observable$,
    get active() {
      return active;
    },
    get subscribes() {
      return subscribes;
    },
  };
}

describe("observe", () => {
  it("returns synchronous initial emissions directly from render without calling setValue", () => {
    const count$ = new BehaviorSubject(42);
    const slot = createObserveSlot();

    const returned = slot.render(observe(count$));

    expect(returned).toBe(42);
    expect(slot.currentValue).toBe(42);
    expect(slot.setValueCalls).toEqual([]);
  });

  it("returns the final value when an observable emits multiple values synchronously", () => {
    const slot = createObserveSlot();

    const returned = slot.render(observe(of(1, 2, 3)));

    expect(returned).toBe(3);
    expect(slot.setValueCalls).toEqual([]);
  });

  it("preserves falsy and nullish synchronous initial values instead of returning noChange", () => {
    for (const value of [0, "", false, null, undefined]) {
      const slot = createObserveSlot();
      const returned = slot.render(observe(new BehaviorSubject<unknown>(value)));

      expect(returned).toBe(value);
      expect(returned).not.toBe(noChange);
    }
  });

  it("returns noChange for async observables and pushes subsequent emissions synchronously via setValue", () => {
    const subject$ = new Subject<string>();
    const slot = createObserveSlot();

    expect(slot.render(observe(subject$))).toBe(noChange);
    expect(slot.setValueCalls).toEqual([]);

    subject$.next("first");
    subject$.next("second");

    expect(slot.setValueCalls).toEqual(["first", "second"]);
    expect(slot.currentValue).toBe("second");
  });

  it("does not re-subscribe when re-rendered with the same observable reference", () => {
    let subscribeCount = 0;
    const source$ = new Observable<number>((subscriber) => {
      subscribeCount += 1;
      subscriber.next(subscribeCount);
    });
    const slot = createObserveSlot();

    expect(slot.render(observe(source$))).toBe(1);
    expect(slot.render(observe(source$))).toBe(noChange);
    expect(subscribeCount).toBe(1);
  });

  it("unsubscribes from the previous observable and subscribes to the new one when swapped", () => {
    const first$ = new Subject<string>();
    const trackedFirst = track(first$);
    const second$ = new BehaviorSubject("second-init");
    const slot = createObserveSlot();

    slot.render(observe(trackedFirst.observable$));
    first$.next("a");
    expect(slot.currentValue).toBe("a");
    expect(trackedFirst.active).toBe(1);

    const returned = slot.render(observe(second$));
    expect(trackedFirst.active).toBe(0);
    expect(returned).toBe("second-init");

    first$.next("stale");
    expect(slot.currentValue).toBe("second-init");

    second$.next("second-next");
    expect(slot.currentValue).toBe("second-next");
  });

  it("unsubscribes on disconnect and ignores emissions while disconnected", () => {
    const subject$ = new BehaviorSubject("init");
    const tracked = track(subject$);
    const slot = createObserveSlot();

    expect(slot.render(observe(tracked.observable$))).toBe("init");
    expect(tracked.active).toBe(1);

    slot.disconnect();
    expect(tracked.active).toBe(0);

    subject$.next("while-disconnected");
    expect(slot.setValueCalls).toEqual([]);
    expect(slot.currentValue).toBe("init");
  });

  it("re-subscribes on reconnect and applies synchronous latest values via setValue", () => {
    const count$ = new BehaviorSubject(1);
    const slot = createObserveSlot();

    expect(slot.render(observe(count$))).toBe(1);

    slot.disconnect();
    count$.next(2);
    count$.next(3);
    expect(slot.setValueCalls).toEqual([]);

    slot.reconnect();
    expect(slot.setValueCalls).toEqual([3]);
    expect(slot.currentValue).toBe(3);

    count$.next(4);
    expect(slot.setValueCalls).toEqual([3, 4]);
  });

  it("does not call setValue on reconnect when the observable emits no synchronous value", () => {
    const subject$ = new Subject<string>();
    const slot = createObserveSlot();

    slot.render(observe(subject$));
    slot.disconnect();
    slot.reconnect();

    expect(slot.setValueCalls).toEqual([]);

    subject$.next("after-reconnect");
    expect(slot.setValueCalls).toEqual(["after-reconnect"]);
  });

  it("defers subscription when rendered while disconnected and subscribes only to the latest observable on reconnect", () => {
    let firstSubscribed = false;
    let secondSubscribed = false;
    const first$ = new Observable<string>((subscriber) => {
      firstSubscribed = true;
      subscriber.next("first");
    });
    const second$ = new Observable<string>((subscriber) => {
      secondSubscribed = true;
      subscriber.next("second");
    });
    const slot = createObserveSlot({ connected: false });

    expect(slot.render(observe(first$))).toBe(noChange);
    expect(slot.render(observe(second$))).toBe(noChange);
    expect(firstSubscribed).toBe(false);
    expect(secondSubscribed).toBe(false);

    // Disconnecting when never subscribed should not throw
    expect(() => slot.disconnect()).not.toThrow();

    slot.reconnect();
    expect(firstSubscribed).toBe(false);
    expect(secondSubscribed).toBe(true);
    expect(slot.setValueCalls).toEqual(["second"]);
  });

  it("cleans up cleanly if disconnected re-entrantly during synchronous subscribe", () => {
    let unsubscribed = false;
    const slot = createObserveSlot();
    const reentrant$ = new Observable<string>((subscriber) => {
      subscriber.next("before-disconnect");
      slot.disconnect();
      subscriber.next("after-disconnect");
      return () => {
        unsubscribed = true;
      };
    });

    const returned = slot.render(observe(reentrant$));

    expect(returned).toBe(noChange);
    expect(unsubscribed).toBe(true);
    expect(slot.setValueCalls).toEqual([]);
  });

  it("ignores stale emissions from a previous generation even if the old subscription still invokes its callback", () => {
    const slot = createObserveSlot();
    const next$ = new BehaviorSubject("next");
    let emitToFirst: ((v: string) => void) | undefined;

    // Minimal subscribable whose callback can still fire after unsubscribe (exercises the gen guard directly)
    const stubbornFirst$ = {
      subscribe(next: (v: string) => void) {
        emitToFirst = next;
        return { unsubscribe: vi.fn() };
      },
    } as unknown as Observable<string>;

    slot.render(observe(stubbornFirst$));
    slot.render(observe(next$));

    emitToFirst?.("stale-from-first");
    expect(slot.currentValue).toBe("next");
    expect(slot.setValueCalls).toEqual([]);
  });
});

describe("withEffect", () => {
  it("renders the template synchronously and runs a single effect without overwriting the template", () => {
    const trigger$ = new Subject<number>();
    const sideEffect = vi.fn();
    const template = html`<div>content</div>`;
    const slot = createObserveSlot();

    const returned = slot.render(withEffect(template, trigger$.pipe(tap(sideEffect))));

    expect(returned).toBe(template);
    expect(slot.setValueCalls).toEqual([]);

    trigger$.next(1);
    trigger$.next(2);

    expect(sideEffect).toHaveBeenCalledTimes(2);
    expect(sideEffect).toHaveBeenNthCalledWith(1, 1);
    expect(sideEffect).toHaveBeenNthCalledWith(2, 2);
    expect(slot.setValueCalls).toEqual([]);
    expect(slot.currentValue).toBe(template);
  });

  it("subscribes to multiple effects and unsubscribes from all of them on disconnect", () => {
    const a$ = new Subject<string>();
    const b$ = new Subject<number>();
    const onA = vi.fn();
    const onB = vi.fn();
    const trackedA = track(a$.pipe(tap(onA)));
    const trackedB = track(b$.pipe(tap(onB)));
    const template = html`<div>multi</div>`;
    const slot = createObserveSlot();

    expect(slot.render(withEffect(template, trackedA.observable$, trackedB.observable$))).toBe(template);
    expect(trackedA.active + trackedB.active).toBe(2);

    a$.next("x");
    b$.next(9);
    expect(onA).toHaveBeenCalledWith("x");
    expect(onB).toHaveBeenCalledWith(9);
    expect(slot.setValueCalls).toEqual([]);

    slot.disconnect();
    expect(trackedA.active + trackedB.active).toBe(0);

    a$.next("ignored");
    b$.next(99);
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledTimes(1);

    slot.reconnect();
    expect(trackedA.active + trackedB.active).toBe(2);
    expect(slot.setValueCalls).toEqual([template]);

    a$.next("resumed");
    expect(onA).toHaveBeenCalledWith("resumed");
  });

  it("handles zero effects gracefully", () => {
    const template = html`<div>no-effects</div>`;
    const slot = createObserveSlot();

    expect(slot.render(withEffect(template))).toBe(template);
    expect(() => slot.disconnect()).not.toThrow();
    slot.reconnect();
    expect(slot.setValueCalls).toEqual([template]);
  });

  it("tears down all effects cleanly if an effect triggers disconnect re-entrantly during subscribe", () => {
    const slot = createObserveSlot();
    let firstTornDown = false;
    let secondTornDown = false;

    const first$ = new Observable<void>(() => {
      slot.disconnect();
      return () => {
        firstTornDown = true;
      };
    });
    const second$ = new Observable<void>(() => () => {
      secondTornDown = true;
    });

    const returned = slot.render(withEffect(html`<div>reentrant</div>`, first$, second$));

    expect(returned).toBe(noChange);
    expect(firstTornDown).toBe(true);
    expect(secondTornDown).toBe(true);
  });

  it("tears down prior effects and skips remaining effects if an effect errors synchronously", () => {
    let firstTornDown = false;
    const thirdSubscribed = vi.fn();

    const first$ = new Observable<void>(() => () => {
      firstTornDown = true;
    });
    const failing$ = new Observable<void>((subscriber) => {
      subscriber.error(new Error("effect boom"));
    });
    const third$ = new Observable<void>(() => {
      thirdSubscribed();
    });

    const directiveResult = withEffect(html`<div>err</div>`, first$, failing$, third$);
    const { values } = directiveResult as unknown as { values: [Observable<unknown>] };
    const onError = vi.fn();
    values[0].subscribe({ error: onError });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(firstTornDown).toBe(true);
    expect(thirdSubscribed).not.toHaveBeenCalled();
  });
});
