import { computeTransformedDimensions } from "./transform";
import type { PreviewTransform } from "./types";

export interface BakedStreamHandle {
  readonly stream: MediaStream;
  readonly videoTrack: MediaStreamTrack;
  stop(): void;
}

export function createBakedVideoStream(videoElement: HTMLVideoElement, getTransform: () => PreviewTransform, targetFps: number): BakedStreamHandle {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context for baked transform recording.");
  }

  const initialWidth = videoElement.videoWidth || 1280;
  const initialHeight = videoElement.videoHeight || 720;
  const initialDims = computeTransformedDimensions(initialWidth, initialHeight, getTransform());
  canvas.width = Math.max(2, initialDims.width);
  canvas.height = Math.max(2, initialDims.height);

  let stopped = false;
  let rafId = 0;

  const drawFrame = (): void => {
    if (stopped) return;
    if (videoElement.readyState >= 2 && videoElement.videoWidth > 0 && videoElement.videoHeight > 0) {
      const transform = getTransform();
      const srcW = videoElement.videoWidth;
      const srcH = videoElement.videoHeight;
      const outDims = computeTransformedDimensions(srcW, srcH, transform);

      if (canvas.width !== outDims.width || canvas.height !== outDims.height) {
        canvas.width = Math.max(2, outDims.width);
        canvas.height = Math.max(2, outDims.height);
      }

      ctx.save();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2);
      if (transform.rotate !== 0) {
        ctx.rotate((transform.rotate * Math.PI) / 180);
      }
      ctx.scale(transform.flipH ? -1 : 1, transform.flipV ? -1 : 1);
      ctx.drawImage(videoElement, -srcW / 2, -srcH / 2, srcW, srcH);
      ctx.restore();
    }
  };

  drawFrame();

  const fps = Math.max(10, Math.min(120, Math.round(targetFps || 30)));
  const intervalMs = Math.max(16, Math.round(1000 / fps));

  const onRaf = (): void => {
    if (stopped) return;
    drawFrame();
    rafId = requestAnimationFrame(onRaf);
  };
  rafId = requestAnimationFrame(onRaf);

  // Timer backup keeps frames pumping if the tab loses foreground focus and rAF pauses.
  const timerId = window.setInterval(() => {
    if (!stopped && document.visibilityState === "hidden") {
      drawFrame();
    }
  }, intervalMs);

  const stream = canvas.captureStream(fps);
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stopped = true;
    cancelAnimationFrame(rafId);
    window.clearInterval(timerId);
    throw new Error("canvas.captureStream() produced no video track.");
  }

  return {
    stream,
    videoTrack,
    stop(): void {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(rafId);
      window.clearInterval(timerId);
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during teardown.
        }
      }
    },
  };
}
