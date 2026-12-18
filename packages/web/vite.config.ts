import { defineConfig } from "vite";

// The browser page `adroit-next serve --page` serves. Relative paths, so it
// is served from wherever the page folder is.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  // When the page was built, as `just page` stamps it for the server built beside it.
  define: { __ADROIT_BUILT__: JSON.stringify(Number(process.env.ADROIT_BUILT) || null) },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
