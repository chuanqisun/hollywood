import { BehaviorSubject } from "rxjs";

export interface PwaRegisterOptions {
  readonly immediate?: boolean;
  readonly onNeedRefresh?: () => void;
  readonly onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
  readonly onRegisterError?: (error: unknown) => void;
}

export type PwaRegistrar = (options?: PwaRegisterOptions) => (reloadPage?: boolean) => Promise<void>;

export interface PwaUpdater {
  readonly updateAvailable$: BehaviorSubject<boolean>;
  readonly updating$: BehaviorSubject<boolean>;
  init(): () => void;
  applyUpdate(): Promise<void>;
}

/**
 * Non-blocking PWA update controller.
 * Surfaces waiting service worker updates via `updateAvailable$` so the user
 * can reload from the app header whenever convenient (never interrupting a take).
 */
export function createPwaUpdater(options: { readonly registrar: PwaRegistrar; readonly doc?: Document }): PwaUpdater {
  const updateAvailable$ = new BehaviorSubject(false);
  const updating$ = new BehaviorSubject(false);
  let triggerReload: ((reloadPage?: boolean) => Promise<void>) | null = null;
  let registration: ServiceWorkerRegistration | undefined;

  const checkForUpdate = () => {
    if (registration) void registration.update().catch(() => {});
  };

  const init = () => {
    triggerReload = options.registrar({
      immediate: true,
      onNeedRefresh: () => updateAvailable$.next(true),
      onRegisteredSW: (_swUrl, reg) => {
        registration = reg;
      },
      onRegisterError: () => {
        // Offline registration is best-effort (e.g. disabled in private browsing or unsupported origins).
      },
    });

    const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
    if (!doc) return () => {};

    const onVisibility = () => {
      if (doc.visibilityState === "visible") checkForUpdate();
    };
    doc.addEventListener("visibilitychange", onVisibility);
    return () => doc.removeEventListener("visibilitychange", onVisibility);
  };

  const applyUpdate = async () => {
    if (!triggerReload || !updateAvailable$.value || updating$.value) return;
    updating$.next(true);
    try {
      await triggerReload(true);
    } catch {
      updating$.next(false);
    }
  };

  return { updateAvailable$, updating$, init, applyUpdate };
}
