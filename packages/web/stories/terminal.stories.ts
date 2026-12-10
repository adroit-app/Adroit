import type { Meta, StoryObj } from "@storybook/web-components-vite";
import "../../term/src/comparison.ts";
import "./terminal-live.ts";

export default { title: "Terminal" } satisfies Meta;
export const RenderingComparison: StoryObj = {
  render: () => document.createElement("adroit-terminal-comparison"),
};
export const LiveInput: StoryObj = {
  render: () => document.createElement("adroit-terminal-live-fixture"),
};
export const LiveInANamedTheme: StoryObj = {
  render: () => {
    const fixture = document.createElement("adroit-terminal-live-fixture") as HTMLElement & {
      theme(name: string): void;
    };
    fixture.theme("Dawnfox");
    return fixture;
  },
  play: async ({ canvasElement }) => {
    const fixture = canvasElement.querySelector("adroit-terminal-live-fixture") as HTMLElement & {
      theme(name: string): void;
    };
    const ground = () =>
      fixture.querySelector<HTMLElement>(".term-view")?.style.backgroundColor ?? "";
    const until = async (done: () => boolean) => {
      for (let attempt = 0; attempt < 300 && !done(); attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      if (!done()) throw new Error(`the terminal is drawn on ${ground()}`);
    };
    // Dawnfox's ground, then TokyoNight's.
    await until(() => ground() === "rgb(250, 244, 237)");
    fixture.theme("TokyoNight");
    await until(() => ground() === "rgb(26, 27, 38)");
  },
};
export const LiveKeepsTheFontItOpenedIn: StoryObj = {
  render: () => {
    document.documentElement.style.setProperty("--terminal-font", '"Menlo", "Adroit Terminal"');
    return document.createElement("adroit-terminal-live-fixture");
  },
  play: async ({ canvasElement }) => {
    const root = document.documentElement.style;
    const view = () => canvasElement.querySelector<HTMLElement>(".term-view");
    try {
      for (
        let attempt = 0;
        attempt < 300 && !view()?.style.getPropertyValue("--terminal-font");
        attempt++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      root.setProperty("--terminal-font", '"Courier New", "Adroit Terminal"');
      const drawn = getComputedStyle(view() ?? document.body).getPropertyValue("--terminal-font");
      if (drawn.trim() !== '"Menlo", "Adroit Terminal"')
        throw new Error(`the open terminal took ${drawn}`);
    } finally {
      root.removeProperty("--terminal-font");
    }
  },
};
