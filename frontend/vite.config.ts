import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Build output must match what backend/app.py serves:
//   frontend/dist/index.html  referencing  /assets/app.js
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
        entryFileNames: "assets/app.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
