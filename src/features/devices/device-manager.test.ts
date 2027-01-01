import { describe, expect, it } from "vitest";
import type { DeviceOption } from "../../shared/media-types";
import { pickNextUnopenedDevice } from "./device-manager";

describe("device-manager", () => {
  it("picks the first available device that is not already opened", () => {
    const devices: DeviceOption[] = [
      { deviceId: "cam-1", groupId: "g1", kind: "videoinput", label: "Brio" },
      { deviceId: "cam-2", groupId: "g2", kind: "videoinput", label: "Integrated" },
    ];

    expect(pickNextUnopenedDevice(devices, new Set())?.deviceId).toBe("cam-1");
    expect(pickNextUnopenedDevice(devices, new Set(["cam-1"]))?.deviceId).toBe("cam-2");
    expect(pickNextUnopenedDevice(devices, new Set(["cam-1", "cam-2"]))).toBeUndefined();
  });
});
