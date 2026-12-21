import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    host: "0.0.0.0",
    // sandboxed preview serves the dev server under a dynamic *.e2b.app host
    allowedHosts: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});
