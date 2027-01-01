import { resolve } from "node:path";
import { defineConfig } from "vite";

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
      },
    },
  },
});
