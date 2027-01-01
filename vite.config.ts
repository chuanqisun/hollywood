import { resolve } from "node:path";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  base: "/hollywood/",
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["icons/icon.svg", "icons/apple-touch-icon.png"],
      manifest: {
        name: "Hollywood",
        short_name: "Hollywood",
        description: "Multi-source parallel studio recorder for camera, screen, and audio.",
        theme_color: "#111113",
        background_color: "#111113",
        display: "standalone",
        start_url: "/hollywood/",
        scope: "/hollywood/",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["index.html", "design-system.html", "assets/*.{js,css}"],
        globIgnores: ["src/**", "assets/camera-*", "assets/videoRecorder-*", "assets/screenRecorder-*", "assets/soundRecorder-*", "assets/visual-*"],
        cleanupOutdatedCaches: true,
        navigateFallback: "index.html",
        navigateFallbackDenylist: [/\/design-system\.html$/, /\/src\/experiments\//],
      },
    }),
  ],
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        designSystem: resolve(import.meta.dirname, "design-system.html"),
      },
    },
  },
});
