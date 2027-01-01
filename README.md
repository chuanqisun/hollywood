# Hollywood

![Hollywood — Multi-source parallel studio recorder](./docs/assets/hero.webp)

**Hollywood** is an offline-ready, multi-source studio recorder built with TypeScript, RxJS, and `lit-html`. Capture multiple cameras, screens, microphones, and system audio streams in parallel with hardware camera controls, live metering, local OPFS storage, and persistent per-device preferences.

[Open Hollywood](https://chuanqisun.github.io/hollywood/)

## Highlights

- **Parallel multi-stem capture** — arm any mix of cameras, screen shares, microphones, and system audio, then record synchronized stems and capture multi-camera photos (`Space` to record/stop, `P` to snap all cameras).
- **Camera hardware & assist HUD** — UVC focus/exposure/zoom/white-balance controls, interactive AF/AE metering region, live sharpness & luminance histogram overlay, and live flip/rotate transforms.
- **Studio audio engine** — 36-band real-time spectrum analyzer, clipping peak-hold meters, live gain/monitoring (`setSinkId`), and uncompressed WAV (`16-bit` / `32-bit float`) or compressed recording.
- **3-tier persisted preferences** — built-in smart defaults, source-type defaults, and per-device overrides stored in IndexedDB (`idb-keyval`), with one-click reset back to defaults.
- **Local vault & batch export** — recordings persist in the Origin Private File System (OPFS) with session JSON manifests and one-click folder export via the File System Access API.
- **Offline-ready PWA** — installable desktop/mobile web app powered by `vite-plugin-pwa`, with a non-blocking **Update** button in the header whenever a new release is ready.
- **Cross-platform design system** — normalized utility-first dark studio controls (`26px` rhythm, 3-stop type ramp, zero drop shadows) verified in a live kitchen sink at [`design-system.html`](./design-system.html) (also linked from **Menu**).

## Getting Started

### Prerequisites

- Node.js 22+ and npm
- A Chromium-based browser for full MediaRecorder, UVC camera controls, OPFS, and File System Access API support

### Install & Run

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (defaults to `/recorder/`):

- **App:** `/recorder/`
- **Design System Kitchen Sink:** `/recorder/design-system.html`

### Scripts

| Command           | Description                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `npm run dev`     | Start the Vite development server                                                           |
| `npm run check`   | Format (`oxfmt`), type-check (`tsc`), build (`vite build`), and test (`vitest run`)         |
| `npm run build`   | Type-check and build production + PWA assets into `dist/`                                   |
| `npm run preview` | Serve the production `dist/` build locally (useful for testing PWA offline/update behavior) |
| `npm run test`    | Run the Vitest unit test suite                                                              |
| `npm run format`  | Format source files with `oxfmt`                                                            |

## Project Structure

```text
├── index.html                  # Main Hollywood PWA entry
├── design-system.html          # Standalone design system kitchen sink entry
├── public/icons/               # Clapperboard SVG & PWA raster icons
├── src/
│   ├── app.component.ts        # Root composition shell
│   ├── design-system.component.* # Kitchen sink showcase
│   ├── style.css               # Shared design system entry (tokens, reset, controls, utilities)
│   ├── styles/                 # Normalized cross-platform CSS tokens & control primitives
│   ├── shared/                 # Capability detection, formatting, Rx helpers, shared UI primitives
│   ├── ui-kit/                 # Lightweight RxJS + lit-html reactive component kernel
│   └── features/
│       ├── devices/            # Hardware enumeration & device picker helpers
│       ├── notifications/      # Footer status bar & notification history drawer
│       ├── outputs/            # OPFS vault, waveform thumbs, batch folder export
│       ├── preferences/        # 3-tier idb-keyval persistence store
│       ├── pwa/                # Non-blocking service worker update controller
│       ├── recording/          # Parallel recording session, TopBar, Menu dialog
│       └── sources/            # Camera, Screen, and Audio source engines & colocated UI
└── docs/agent-instructions/    # Coding, component, CSS, and refactor guides
```

## License

MIT
