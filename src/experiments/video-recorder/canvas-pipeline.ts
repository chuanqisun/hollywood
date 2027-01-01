import type { VideoTransform } from "./camera-types";
import { computeCanvasTransformSpec } from "./transform-math";

export interface BakedVideoPipeline {
  readonly stream: MediaStream;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  stop(): void;
}

const METADATA_WAIT_TIMEOUT_MS = 1500;

export async function createBakedVideoPipeline(
  videoTrack: MediaStreamTrack,
  transform: VideoTransform,
  audioTrack: MediaStreamTrack | null,
): Promise<BakedVideoPipeline> {
  const settings = videoTrack.getSettings();
  const sourceVideo = document.createElement("video");
  sourceVideo.muted = true;
  sourceVideo.playsInline = true;
  sourceVideo.autoplay = true;
  sourceVideo.srcObject = new MediaStream([videoTrack]);

  await waitForVideoReady(sourceVideo);

  const srcWidth = sourceVideo.videoWidth || settings.width || 1280;
  const srcHeight = sourceVideo.videoHeight || settings.height || 720;
  const targetFps = Math.max(15, Math.min(120, Math.round(settings.frameRate || 30)));
  const initialSpec = computeCanvasTransformSpec(srcWidth, srcHeight, transform);

  const canvas = document.createElement("canvas");
  canvas.width = initialSpec.outWidth;
  canvas.height = initialSpec.outHeight;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    sourceVideo.pause();
    sourceVideo.srcObject = null;
    throw new Error("Could not initialize 2D canvas context for baked transform recording.");
  }

  let stopped = false;
  let rafId: number | null = null;
  let rvfcId: number | null = null;
  const hasRvfc = typeof sourceVideo.requestVideoFrameCallback === "function" && typeof sourceVideo.cancelVideoFrameCallback === "function";

  const drawCurrentFrame = (): void => {
    if (stopped) return;
    if (sourceVideo.readyState >= 2) {
      const frameW = sourceVideo.videoWidth || srcWidth;
      const frameH = sourceVideo.videoHeight || srcHeight;
      const spec = computeCanvasTransformSpec(frameW, frameH, transform);

      ctx.save();
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(spec.rotateRad);
      ctx.scale(spec.scaleX, spec.scaleY);

      const scaleToCanvas = Math.min(canvas.width / spec.outWidth, canvas.height / spec.outHeight);
      const drawW = frameW * scaleToCanvas;
      const drawH = frameH * scaleToCanvas;
      ctx.drawImage(sourceVideo, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
    }
    scheduleNext();
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    if (hasRvfc) {
      rvfcId = sourceVideo.requestVideoFrameCallback(() => {
        rvfcId = null;
        drawCurrentFrame();
      });
    } else {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        drawCurrentFrame();
      });
    }
  };

  // Paint initial frame synchronously if ready so captureStream starts with real video content
  drawCurrentFrame();

  const canvasStream = canvas.captureStream(targetFps);
  const outputTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (audioTrack && audioTrack.readyState === "live") {
    outputTracks.push(audioTrack);
  }
  const outputStream = new MediaStream(outputTracks);

  return {
    stream: outputStream,
    width: canvas.width,
    height: canvas.height,
    frameRate: targetFps,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (hasRvfc && rvfcId !== null) {
        sourceVideo.cancelVideoFrameCallback(rvfcId);
        rvfcId = null;
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      for (const track of canvasStream.getTracks()) {
        track.stop();
      }
      sourceVideo.pause();
      sourceVideo.srcObject = null;
    },
  };
}

async function waitForVideoReady(video: HTMLVideoElement): Promise<void> {
  try {
    await video.play();
  } catch {
    // Autoplay may still proceed once frames arrive on a muted stream
  }

  if (video.readyState >= 1 && video.videoWidth > 0) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", finish);
      video.removeEventListener("loadeddata", finish);
      resolve();
    };
    const timer = setTimeout(finish, METADATA_WAIT_TIMEOUT_MS);
    video.addEventListener("loadedmetadata", finish);
    video.addEventListener("loadeddata", finish);
  });
}
