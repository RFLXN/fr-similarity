import { defineConfig } from "vite";

// base: "./" lets the built dist/ folder be served from any static host or sub-path.
export default defineConfig({
  base: "./",
  build: { target: "es2022" },
  test: { environment: "node" },
} as never);
