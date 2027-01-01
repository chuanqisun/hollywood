import { html, render } from "lit-html";
import "./app.component.css";
import "./style.css";
import { component } from "./ui-kit";

interface ExperimentLink {
  readonly title: string;
  readonly href: string;
  readonly tag?: string;
  readonly summary: string;
}

const BASE_URL = import.meta.env.BASE_URL;

const FUNCTIONAL_EXPERIMENTS: readonly ExperimentLink[] = [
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

const VISUAL_EXPERIMENTS: readonly ExperimentLink[] = [
  {
    title: "01 · Dieter Light",
    tag: "Light · Industrial",
    href: `${BASE_URL}src/experiments/visual/01-dieter-light.html`,
    summary: "Warm alabaster Braun/Rams instrument with zero boxes, on-canvas click-to-focus & EV drag, horizontal scrub values, and razor-thin audio meters.",
  },
  {
    title: "02 · Cinema Monitor",
    tag: "Dark · Optical",
    href: `${BASE_URL}src/experiments/visual/02-cinema-monitor.html`,
    summary: "Frameless Leica/Blackmagic optical darkroom with Sobel cyan focus peaking, exposure zebras, live RGB histogram/scopes, and inertial lens ring.",
  },
  {
    title: "03 · Studio Ribbon",
    tag: "Light · Mixer",
    href: `${BASE_URL}src/experiments/visual/03-studio-ribbon.html`,
    summary: "Anodized channel-strip ribbon with custom SVG rotary encoders, meter-integrated vertical faders, and live composable +CAM/+SCR/+MIC/+SYS strips.",
  },
  {
    title: "04 · Spatial Desk",
    tag: "Dark · Freeform",
    href: `${BASE_URL}src/experiments/visual/04-spatial-desk.html`,
    summary:
      "Zero-chrome spatial workbench with freely draggable/resizable feeds, animated Bézier data-flow tethers, and contextual floating micro-inspectors.",
  },
  {
    title: "05 · Typographic Console",
    tag: "Light · Swiss",
    href: `${BASE_URL}src/experiments/visual/05-typographic-console.html`,
    summary: "Pure-white Swiss editorial grid with zero borders/radius, inline scrubbable tabular parameters, live sparklines, and full keyboard velocity.",
  },
  {
    title: "06 · Ambient Zen",
    tag: "Light · Calm",
    href: `${BASE_URL}src/experiments/visual/06-ambient-zen.html`,
    summary:
      "Soft Nordic daylight studio with progressive disclosure, breathing acoustic gain bubbles, golden-ratio reflow, and smooth-interpolating look presets.",
  },
  {
    title: "07 · Split Lens",
    tag: "18% Grey · Optical",
    href: `${BASE_URL}src/experiments/visual/07-split-lens.html`,
    summary: "Color-neutral 18% grey grading stage with draggable RAW-vs-TUNED split wipe, Kelvin spectrum bar, engraved EV/focus scales, and RGB parade.",
  },
  {
    title: "08 · Command HUD",
    tag: "Dark · Power",
    href: `${BASE_URL}src/experiments/visual/08-command-hud.html`,
    summary: "Keyboard-first carbon cockpit with ⌘K / live command palette, inline wheel-scrubbable HUD tokens, and direct-drag stacked audio waveforms.",
  },
  {
    title: "09 · Broadcast Deck",
    tag: "Dark · Tactile",
    href: `${BASE_URL}src/experiments/visual/09-broadcast-deck.html`,
    summary: "ATEM/Loupedeck multiviewer wall paired with a tactile tap-pad matrix, 4 remapping LED rotary encoders, and 24-segment stereo bus bargraphs.",
  },
  {
    title: "10 · Fluid Timeline",
    tag: "Light · Parallel Tape",
    href: `${BASE_URL}src/experiments/visual/10-fluid-timeline.html`,
    summary: "Daylight parallel stem streamer where every source streams live onto its own mineral-ink scrolling waveform or keyframe/bitrate tape lane.",
  },
];

const AppComponent = component(() => {
  return html`
    <main class="app-component">
      <header>
        <h1>Demo Recorder — Experiments</h1>
        <p>Isolated functional API prototypes and self-contained visual aesthetic explorations.</p>
      </header>

      <section class="experiment-section">
        <h2>Functional Prototypes</h2>
        <nav class="experiment-grid">
          ${FUNCTIONAL_EXPERIMENTS.map(
            (item) => html`
              <a class="experiment-card" href=${item.href}>
                <h3>${item.title}</h3>
                <p>${item.summary}</p>
              </a>
            `,
          )}
        </nav>
      </section>

      <section class="experiment-section">
        <h2>Visual Aesthetic Explorations (Self-Contained HTML)</h2>
        <nav class="experiment-grid">
          ${VISUAL_EXPERIMENTS.map(
            (item) => html`
              <a class="experiment-card" href=${item.href}>
                <div class="card-head">
                  <h3>${item.title}</h3>
                  ${item.tag ? html`<span class="card-tag">${item.tag}</span>` : ""}
                </div>
                <p>${item.summary}</p>
              </a>
            `,
          )}
        </nav>
      </section>
    </main>
  `;
});

render(AppComponent(), document.querySelector<HTMLDivElement>("#app")!);
