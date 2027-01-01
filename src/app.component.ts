import { html, render } from "lit-html";
import "./style.css";
import "./app.component.css";
import { component } from "./ui-kit";

interface ExperimentLink {
  readonly title: string;
  readonly href: string;
  readonly summary: string;
}

const BASE_URL = import.meta.env.BASE_URL;

const EXPERIMENTS: readonly ExperimentLink[] = [
  {
    title: "Sound Recorder",
    href: `${BASE_URL}src/experiments/sound-recorder/index.html`,
    summary: "Parallel microphones + system/window/tab audio capture, DSP controls, live meters, sink routing, compressed & lossless WAV stems.",
  },
  {
    title: "Video Recorder",
    href: `${BASE_URL}src/experiments/video-recorder/index.html`,
    summary: "Parallel multi-camera video capture, manual focus/exposure/WB/PTZ hardware controls, preview flip/rotate, raw or baked recording.",
  },
  {
    title: "Screen Recorder",
    href: `${BASE_URL}src/experiments/screen-recorder/index.html`,
    summary:
      "Parallel multi-surface display/window/tab capture, CaptureController focus & zoom, region/element capture probe, split audio, preview transforms.",
  },
  {
    title: "Camera (Still Photo)",
    href: `${BASE_URL}src/experiments/camera/index.html`,
    summary:
      "Multi-camera still photography via ImageCapture takePhoto/grabFrame + canvas fallback, hardware photo controls, transforms, timer, burst & gallery.",
  },
];

const AppComponent = component(() => {
  return html`
    <main class="app-component">
      <header>
        <h1>Demo Recorder — Isolated Prototypes</h1>
        <p>Four standalone capability experiments sharing only <code>src/ui-kit</code>.</p>
      </header>
      <nav class="experiment-grid">
        ${EXPERIMENTS.map(
          (item) => html`
            <a class="experiment-card" href=${item.href}>
              <h2>${item.title}</h2>
              <p>${item.summary}</p>
            </a>
          `,
        )}
      </nav>
    </main>
  `;
});

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
