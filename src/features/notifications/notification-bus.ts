import { BehaviorSubject } from "rxjs";

export interface StatusNotification {
  readonly id: number;
  readonly kind: "info" | "error";
  readonly text: string;
  readonly timestampMs: number;
}

export const MAX_NOTIFICATION_HISTORY = 100;

export interface NotificationBus {
  readonly items$: BehaviorSubject<readonly StatusNotification[]>;
  info(text: string, nowMs?: number): void;
  error(text: string, nowMs?: number): void;
  clear(): void;
}

export function createNotificationBus(): NotificationBus {
  const items$ = new BehaviorSubject<readonly StatusNotification[]>([]);
  let nextId = 1;

  const push = (kind: "info" | "error", text: string, nowMs = Date.now()): void => {
    const entry: StatusNotification = { id: nextId++, kind, text, timestampMs: nowMs };
    const next = [entry, ...items$.value];
    items$.next(next.length > MAX_NOTIFICATION_HISTORY ? next.slice(0, MAX_NOTIFICATION_HISTORY) : next);
  };

  return {
    items$,
    info: (text, nowMs) => push("info", text, nowMs),
    error: (text, nowMs) => push("error", text, nowMs),
    clear() {
      if (items$.value.length > 0) items$.next([]);
    },
  };
}
