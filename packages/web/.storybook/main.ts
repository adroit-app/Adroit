import type { StorybookConfig } from "@storybook/web-components-vite";

const config: StorybookConfig = {
  stories: ["../stories/**/*.stories.ts"],
  framework: "@storybook/web-components-vite",
  core: { disableTelemetry: true },
  viteFinal: (vite) => ({
    ...vite,
    optimizeDeps: {
      ...vite.optimizeDeps,
      // They import files by Vite's `?url` and `?raw`, which bundling them
      // ahead for the dev server cannot load.
      exclude: [...(vite.optimizeDeps?.exclude ?? []), "@adroit-app/chat-ui", "@arto-app/markdown"],
    },
  }),
};

export default config;
