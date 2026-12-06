import { defineConfig } from "vite";

// The browser page `adroit-next serve --page` serves. Relative paths, so it
// is served from wherever the page folder is.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
