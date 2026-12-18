import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Builds the embedded admin SPA into ./dist. The Cloudflare Worker serves
// ./dist via the [assets] binding in wrangler.toml.
export default defineConfig({
  root: "app",
  publicDir: path.resolve(__dirname, "app/public"),
  plugins: [react()],
  resolve: {
    alias: {
      "~": path.resolve(__dirname, "app"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    // No source maps in the live build (10.5): smaller download; turn on locally if needed.
    sourcemap: false,
  },
  server: {
    port: 5173,
    // In local dev, forward backend paths to the Worker (wrangler dev, port 8787).
    proxy: {
      "/api": "http://localhost:8787",
      "/auth": "http://localhost:8787",
      "/webhooks": "http://localhost:8787",
    },
  },
});
