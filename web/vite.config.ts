import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const api = process.env.BUNHUB_API ?? "http://127.0.0.1:7070";
const proxy = { target: api, changeOrigin: false };

// Run from the repo root or from web/: paths are relative to this file.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true, routesDirectory: "./src/routes", generatedRouteTree: "./src/routeTree.gen.ts" }),
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/api": proxy,
      "/healthz": proxy,
      "/internal": proxy,
      // git smart HTTP: /:owner/:repo.git/...
      "^/[^/]+/[^/]+\\.git/": proxy,
    },
  },
});
