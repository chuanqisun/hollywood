import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const visualDir = resolve(import.meta.dirname, "src/experiments/visual");
const visualInputs = Object.fromEntries(
  readdirSync(visualDir)
    .filter((file) => file.endsWith(".html"))
    .sort()
    .map((file) => [`visual-${file.replace(/\.html$/, "")}`, resolve(visualDir, file)]),
);

export default defineConfig({
  base: "/recorder/",
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        soundRecorder: resolve(import.meta.dirname, "src/experiments/sound-recorder/index.html"),
        videoRecorder: resolve(import.meta.dirname, "src/experiments/video-recorder/index.html"),
        screenRecorder: resolve(import.meta.dirname, "src/experiments/screen-recorder/index.html"),
        camera: resolve(import.meta.dirname, "src/experiments/camera/index.html"),
        ...visualInputs,
      },
    },
  },
});
