import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// backend/app.py serves frontend/dist/index.html (read fresh on every request) and mounts the whole
// dist/assets folder, so asset names can carry a content hash: a rebuild gets new names, and no browser
// keeps running an old bundle from its cache.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://127.0.0.1:8000", changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    // one ~570 kB bundle (React + motion + the app) served locally: splitting buys nothing here
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        entryFileNames: "assets/app-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
