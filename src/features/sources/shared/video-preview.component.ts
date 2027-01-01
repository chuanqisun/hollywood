import { html, nothing, type TemplateResult } from "lit-html";
import { createRef, ref } from "lit-html/directives/ref.js";
import { BehaviorSubject, combineLatest, distinctUntilChanged, map, type Observable } from "rxjs";
import type { VideoTransform } from "../../../shared/media-types";
import { component, observe, withEffect } from "../../../ui-kit";
import { PreviewTransformBar } from "./preview-transform-bar.component";
import { buildCssTransform, computePreviewFitScale } from "./transform";
import { createVideoBinding } from "./video-binding";
import "./video-preview.component.css";

export interface VideoPreviewOverlayContext {
  readonly getVideoElement: () => HTMLVideoElement | null;
  readonly getStageElement: () => HTMLDivElement | null;
  readonly isHovered$: Observable<boolean>;
  readonly previewPaused$: Observable<boolean>;
}

export interface VideoPreviewProps {
  readonly stream$: Observable<MediaStream>;
  readonly transform$: Observable<VideoTransform>;
  readonly dimensions$: Observable<{ readonly width: number; readonly height: number }>;
  readonly paused$: Observable<boolean>;
  readonly onSetTransform: (next: VideoTransform) => void;
  readonly onVideoElement?: (el: HTMLVideoElement | null) => void;
  readonly renderOverlay?: (ctx: VideoPreviewOverlayContext) => TemplateResult | typeof nothing;
}

/**
 * Shared live video preview stage for Camera and Screen panels.
 * Owns video element binding, hover state, fit-scale rotation math, and hover transform controls.
 */
export const VideoPreview = component((props: VideoPreviewProps) => {
  const stageRef = createRef<HTMLDivElement>();
  const isHovered$ = new BehaviorSubject(false);

  const videoBinding = createVideoBinding(props.stream$, props.paused$);
  const attachVideoRef = (el: Element | undefined) => {
    const video = el instanceof HTMLVideoElement ? el : null;
    videoBinding.attach(video);
    props.onVideoElement?.(video);
  };

  const transformStyle$ = combineLatest([props.transform$, props.dimensions$]).pipe(
    map(([transform, dims]) => {
      const stage = stageRef.value;
      const fit = stage ? computePreviewFitScale(stage.clientWidth, stage.clientHeight, dims.width || 16, dims.height || 9, transform.rotation) : 1;
      return `transform: ${buildCssTransform(transform, fit)}`;
    }),
    distinctUntilChanged(),
  );

  const overlay = props.renderOverlay
    ? props.renderOverlay({
        getVideoElement: () => videoBinding.element$.value as HTMLVideoElement | null,
        getStageElement: () => stageRef.value ?? null,
        isHovered$,
        previewPaused$: props.paused$,
      })
    : nothing;

  const template = html`
    <div class="video-preview" ${ref(stageRef)} @pointerenter=${() => isHovered$.next(true)} @pointerleave=${() => isHovered$.next(false)}>
      <video ${ref(attachVideoRef)} autoplay playsinline muted ?hidden=${observe(props.paused$)} style=${observe(transformStyle$)}></video>
      <div class="paused-note mono muted" ?hidden=${observe(props.paused$.pipe(map((p) => !p)))}>Preview paused while recording</div>
      ${overlay} ${PreviewTransformBar({ transform$: props.transform$, onChange: props.onSetTransform })}
    </div>
  `;

  return withEffect(template, videoBinding.effect$);
});
