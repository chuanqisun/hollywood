import { describe, expect, it, vi } from "vitest";
import { createPwaUpdater, type PwaRegisterOptions } from "./pwa-updater";

describe("createPwaUpdater", () => {
  it("stays silent until a waiting service worker reports a refresh is needed", () => {
    let captured: PwaRegisterOptions | undefined;
    const updater = createPwaUpdater({
      registrar: (opts) => {
        captured = opts;
        return async () => {};
      },
    });

    const dispose = updater.init();
    expect(updater.updateAvailable$.value).toBe(false);
    expect(updater.updating$.value).toBe(false);

    captured?.onNeedRefresh?.();
    expect(updater.updateAvailable$.value).toBe(true);
    dispose();
  });

  it("applies the waiting update on user click without duplicate concurrent triggers", async () => {
    let captured: PwaRegisterOptions | undefined;
    let resolveReload!: () => void;
    const reloadSpy = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveReload = resolve;
        }),
    );

    const updater = createPwaUpdater({
      registrar: (opts) => {
        captured = opts;
        return reloadSpy;
      },
    });

    const dispose = updater.init();
    // Clicking before an update exists is a no-op
    await updater.applyUpdate();
    expect(reloadSpy).not.toHaveBeenCalled();

    captured?.onNeedRefresh?.();
    const first = updater.applyUpdate();
    const second = updater.applyUpdate();
    expect(updater.updating$.value).toBe(true);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(reloadSpy).toHaveBeenCalledWith(true);

    resolveReload();
    await Promise.all([first, second]);
    dispose();
  });

  it("recovers updating state if applying the update rejects", async () => {
    let captured: PwaRegisterOptions | undefined;
    const updater = createPwaUpdater({
      registrar: (opts) => {
        captured = opts;
        return async () => {
          throw new Error("SW activation failed");
        };
      },
    });

    const dispose = updater.init();
    captured?.onNeedRefresh?.();
    await updater.applyUpdate();

    expect(updater.updating$.value).toBe(false);
    expect(updater.updateAvailable$.value).toBe(true);
    dispose();
  });

  it("checks for service worker updates when the tab returns to visible", () => {
    let captured: PwaRegisterOptions | undefined;
    const updateSpy = vi.fn(async () => {});
    const listeners = new Map<string, Set<() => void>>();
    let visibilityState: DocumentVisibilityState = "hidden";

    const fakeDoc = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as Document;

    const updater = createPwaUpdater({
      doc: fakeDoc,
      registrar: (opts) => {
        captured = opts;
        return async () => {};
      },
    });

    const dispose = updater.init();
    captured?.onRegisteredSW?.("/recorder/sw.js", { update: updateSpy } as unknown as ServiceWorkerRegistration);

    // Staying hidden should not trigger update check
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(updateSpy).not.toHaveBeenCalled();

    // Returning to visible triggers a background check
    visibilityState = "visible";
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Disposing removes the visibility listener
    dispose();
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });
});
