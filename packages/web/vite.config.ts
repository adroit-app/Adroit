import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build, defineConfig, type Plugin } from "vite";

/**
 * The scripts that run in the frames of web page tabs, each whole in a file
 * of its own under a name that stays: they run before anything could load
 * the rest of them.
 */
function siteScripts(): Plugin {
  return {
    name: "adroit-site-scripts",
    apply: "build",
    async closeBundle() {
      let worker = "";
      for (const name of ["worker", "frame", "shim"]) {
        await build({
          configFile: false,
          root: import.meta.dirname,
          publicDir: false,
          logLevel: "warn",
          define: { __ADROIT_WORKER__: JSON.stringify(worker) },
          build: {
            outDir: "dist/site",
            emptyOutDir: false,
            target: "es2022",
            lib: {
              entry: resolve(import.meta.dirname, `src/site/${name}.ts`),
              formats: ["iife"],
              name: "adroitSite",
              fileName: () => `${name}.js`,
            },
          },
        });
        if (name !== "worker") continue;
        const made = await readFile(resolve(import.meta.dirname, "dist/site/worker.js"));
        worker = createHash("sha256").update(made).digest("hex").slice(0, 16);
      }
    },
  };
}

// The browser page `adroit serve --page` serves. Relative paths, so it
// is served from wherever the page folder is.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  // When the page was built, as `just page` stamps it for the server built beside it.
  define: { __ADROIT_BUILT__: JSON.stringify(Number(process.env.ADROIT_BUILT) || null) },
  plugins: [siteScripts()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
