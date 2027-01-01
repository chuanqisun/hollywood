import { describe, expect, it } from "vitest";
import { createNotificationBus, MAX_NOTIFICATION_HISTORY } from "./notification-bus";

describe("notification-bus", () => {
  it("stores notifications newest-first, caps history, and clears cleanly", () => {
    const bus = createNotificationBus();
    expect(bus.items$.value).toEqual([]);

    bus.info("Added camera", 1000);
    bus.error("Mic failed", 2000);
    expect(bus.items$.value.map((n) => [n.kind, n.text])).toEqual([
      ["error", "Mic failed"],
      ["info", "Added camera"],
    ]);

    for (let i = 0; i < MAX_NOTIFICATION_HISTORY + 5; i += 1) {
      bus.info(`msg-${i}`, 3000 + i);
    }
    expect(bus.items$.value).toHaveLength(MAX_NOTIFICATION_HISTORY);
    expect(bus.items$.value[0].text).toBe(`msg-${MAX_NOTIFICATION_HISTORY + 4}`);

    bus.clear();
    expect(bus.items$.value).toEqual([]);
  });
});
