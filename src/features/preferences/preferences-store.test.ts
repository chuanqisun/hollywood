import { firstValueFrom } from "rxjs";
import { describe, expect, it } from "vitest";
import type { EnvironmentCapabilities } from "../../shared/capabilities";
import { createMemoryKeyValueStore } from "./kv-store";
import { createPreferencesStore } from "./preferences-store";

const CAPS: EnvironmentCapabilities = {
  getDisplayMedia: true,
  setSinkId: true,
  selectAudioOutput: false,
  showDirectoryPicker: true,
  videoMimeTypes: ["video/webm;codecs=vp9,opus", "video/mp4;codecs=avc1.640028,mp4a.40.2"],
  audioMimeTypes: ["audio/webm;codecs=opus", "audio/mp4"],
};

describe("preferences store (3-tier smart defaults, per-device overrides, and reset escape hatches)", () => {
  it("provides distinct smart defaults per source type and persists type-level customizations across reloads", async () => {
    const kv = createMemoryKeyValueStore();
    const first = createPreferencesStore({ capabilities: CAPS, kv });
    await first.ready;

    expect(first.getTypePrefs("camera").photoFormat).toBe("image/jpeg");
    expect(first.getTypePrefs("screen").photoFormat).toBe("image/png");
    expect(first.getTypePrefs("mic").dsp.noiseSuppression).toBe(true);
    expect(first.hasTypeOverride("screen")).toBe(false);

    first.saveScreenPatch({ contentHint: "text", videoBitsPerSecond: 20_000_000, pausePreviewOnRec: true });
    first.updateApp({ allowMultipleExpanded: true });
    first.updateDisplayAudio({ suppressLocalAudioPlayback: true });
    await first.flush();

    const reloaded = createPreferencesStore({ capabilities: CAPS, kv });
    await reloaded.ready;

    expect(reloaded.hasTypeOverride("screen")).toBe(true);
    expect(reloaded.resolveScreen().contentHint).toBe("text");
    expect(reloaded.resolveScreen().videoBitsPerSecond).toBe(20_000_000);
    expect(reloaded.resolveScreen().pausePreviewOnRec).toBe(true);
    expect(await firstValueFrom(reloaded.allowMultipleExpanded$)).toBe(true);
    expect((await firstValueFrom(reloaded.displayAudio$)).suppressLocalAudioPlayback).toBe(true);

    reloaded.resetScreen();
    expect(reloaded.hasTypeOverride("screen")).toBe(false);
    expect(reloaded.resolveScreen()).toEqual(reloaded.factory.types.screen);
  });

  it("isolates per-device overrides per hardware device, inherits non-overridden type defaults, and never persists torch", async () => {
    const kv = createMemoryKeyValueStore();
    const store = createPreferencesStore({ capabilities: CAPS, kv });
    await store.ready;

    const brio = { deviceId: "cam-brio-1", label: "Logitech BRIO" };
    const integrated = { deviceId: "cam-builtin-2", label: "Integrated Camera" };

    store.saveCameraDevicePatch(brio, {
      width: 3840,
      height: 2160,
      transform: { flipH: false, flipV: false, rotation: 90 },
      customLabel: "Overhead Cam",
      controls: { focusMode: "manual", focusDistance: 0.4, torch: true },
    });

    const resolvedBrio = store.resolveCamera(brio);
    const resolvedBuiltIn = store.resolveCamera(integrated);
    expect(resolvedBrio.hasDeviceOverride).toBe(true);
    expect(resolvedBrio.width).toBe(3840);
    expect(resolvedBrio.transform.rotation).toBe(90);
    expect(resolvedBrio.customLabel).toBe("Overhead Cam");
    expect(resolvedBrio.controls).toEqual({ focusMode: "manual", focusDistance: 0.4 });
    expect(resolvedBuiltIn.hasDeviceOverride).toBe(false);
    expect(resolvedBuiltIn.transform.rotation).toBe(0);

    // Updating the Camera type default flows through to non-overridden fields on BRIO and Built-in
    store.updateTypePrefs("camera", { videoBitsPerSecond: 35_000_000, pausePreviewOnRec: true });
    expect(store.resolveCamera(brio).videoBitsPerSecond).toBe(35_000_000);
    expect(store.resolveCamera(brio).pausePreviewOnRec).toBe(true);
    expect(store.resolveCamera(integrated).videoBitsPerSecond).toBe(35_000_000);

    // Escape hatch resets BRIO back to the active Camera type default (preserving type defaults!)
    store.resetCameraDevice(brio);
    const afterReset = store.resolveCamera(brio);
    expect(afterReset.hasDeviceOverride).toBe(false);
    expect(afterReset.width).toBe(1920);
    expect(afterReset.videoBitsPerSecond).toBe(35_000_000);
    expect(afterReset.customLabel).toBeUndefined();
    expect(afterReset.controls).toEqual({});
  });

  it("keeps dual identical cameras isolated, recovers replugged single devices by label, and promotes device settings to type default", async () => {
    const kv = createMemoryKeyValueStore();
    const store = createPreferencesStore({ capabilities: CAPS, kv });
    await store.ready;

    // Two identical cameras keep separate overrides via distinct deviceIds
    store.saveCameraDevicePatch({ deviceId: "usb-port-a", label: "Logitech BRIO" }, { transform: { flipH: true, flipV: false, rotation: 0 } });
    store.saveCameraDevicePatch({ deviceId: "usb-port-b", label: "Logitech BRIO" }, { transform: { flipH: false, flipV: false, rotation: 180 } });
    expect(store.resolveCamera({ deviceId: "usb-port-a", label: "Logitech BRIO" }).transform.flipH).toBe(true);
    expect(store.resolveCamera({ deviceId: "usb-port-b", label: "Logitech BRIO" }).transform.rotation).toBe(180);
    // An unknown third identical camera does NOT ambiguously guess between usb-port-a and usb-port-b
    expect(store.resolveCamera({ deviceId: "usb-port-c", label: "Logitech BRIO" }).hasDeviceOverride).toBe(false);

    // Single unique microphone replugged into a new USB port recovers its preferences via label fallback
    const oldMic = { deviceId: "mic-old-id", label: "PipeWire Loopback Stereo" };
    store.saveMicDevicePatch(oldMic, {
      audioEngine: "wav-32f",
      gain: 1.5,
      customLabel: "Desktop Music",
      dsp: { echoCancellation: "false", noiseSuppression: false, autoGainControl: false, channelCount: 2, sampleRate: 48000 },
    });

    const repluggedMic = { deviceId: "mic-new-id", label: "PipeWire Loopback Stereo" };
    const recovered = store.resolveMic(repluggedMic);
    expect(recovered.hasDeviceOverride).toBe(true);
    expect(recovered.audioEngine).toBe("wav-32f");
    expect(recovered.dsp.channelCount).toBe(2);
    expect(recovered.customLabel).toBe("Desktop Music");

    // Promoting mic settings to Mic type default moves shared settings up while keeping customLabel on the device
    store.promoteMicToDefault(repluggedMic, { ...store.getTypePrefs("mic"), audioEngine: "wav-32f", gain: 1.5, dsp: recovered.dsp });
    expect(store.getTypePrefs("mic").audioEngine).toBe("wav-32f");
    expect(store.resolveMic({ deviceId: "brand-new-mic", label: "Other Mic" }).audioEngine).toBe("wav-32f");
    expect(store.resolveMic(repluggedMic).customLabel).toBe("Desktop Music");

    // Reset all clears preferences without touching unrelated KV keys (such as export folder handles)
    await kv.set("handle:export-folder", { name: "Recordings" });
    await store.resetAll();
    expect(store.hasTypeOverride("mic")).toBe(false);
    expect(store.resolveMic(repluggedMic).hasDeviceOverride).toBe(false);
    expect(await kv.get<{ name: string }>("handle:export-folder")).toEqual({ name: "Recordings" });
  });

  it("falls back gracefully when a previously saved codec is no longer supported by the current browser", async () => {
    const kv = createMemoryKeyValueStore();
    const first = createPreferencesStore({ capabilities: CAPS, kv });
    await first.ready;
    first.saveScreenPatch({ videoMimeType: "video/mp4;codecs=avc1.640028,mp4a.40.2" });
    await first.flush();

    const restrictedCaps: EnvironmentCapabilities = { ...CAPS, videoMimeTypes: ["video/webm;codecs=vp9,opus"] };
    const next = createPreferencesStore({ capabilities: restrictedCaps, kv });
    await next.ready;
    expect(next.resolveScreen().videoMimeType).toBe("video/webm;codecs=vp9,opus");
  });
});
