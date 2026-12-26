import type { Preview } from "@storybook/web-components-vite";
import "@adroit-app/chat-ui";
import "../src/page.css";
import "../src/focus.css";
import "../src/mobile.css";

import { pageScrollbars } from "../src/scrollbars.ts";
import { fitViewport, keepFocusUnzoomed } from "../src/viewport.ts";

let releaseViewport = () => {};
keepFocusUnzoomed();
pageScrollbars();
const preview: Preview = {
  globalTypes: {
    theme: {
      description: "The page's theme",
      toolbar: {
        title: "Theme",
        icon: "mirror",
        items: [
          { value: "dark", title: "Dark", icon: "moon" },
          { value: "light", title: "Light", icon: "sun" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: "dark" },
  parameters: { layout: "fullscreen" },
  decorators: [
    (story, context) => {
      releaseViewport();
      releaseViewport = fitViewport(document.documentElement);
      // The page takes the theme from its root, as it would from the system.
      document.documentElement.dataset.theme = String(context.globals.theme);
      document.body.style.height = "100vh";
      document.getElementById("storybook-root")?.style.setProperty("height", "100vh");
      // A dialog is opened on the body, outside what a story returns, so
      // Storybook would leave it over the next story.
      for (const dialog of document.querySelectorAll("body > dialog")) dialog.remove();
      return story();
    },
  ],
};

export default preview;
