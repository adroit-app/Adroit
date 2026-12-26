import type { Meta, StoryObj } from "@storybook/web-components-vite";
import "../../term/src/comparison.ts";
import trace from "../../term/fixtures/rendering.json";
import { TerminalView } from "../../term/src/view.ts";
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
export const LiveOutputFasterThanFrames: StoryObj = {
  render: () => {
    const stage = document.createElement("div");
    stage.style.cssText = "width:640px;height:400px";
    return stage;
  },
  play: async ({ canvasElement }) => {
    const wire = [trace.initial, ...trace.updates].map((one) =>
      Uint8Array.from(atob(one), (character) => character.charCodeAt(0)),
    );
    let end = (_: undefined) => {};
    const view = new TerminalView({
      recv: async () => wire.shift() ?? new Promise<undefined>((resolve) => (end = resolve)),
      send: async () => {},
      close: () => end(undefined),
    });
    canvasElement.firstElementChild?.append(view.element);
    await view.ready;
    const newest = `update ${String(trace.updates.length - 1).padStart(4, "0")}`;
    let frames = 0;
    // Far fewer frames than changes, and far more than a slow machine needs.
    while (!view.element.textContent?.includes(newest)) {
      if (++frames > trace.updates.length / 2)
        throw new Error(`${newest} is not on screen after ${frames} frames`);
      await new Promise(requestAnimationFrame);
    }
  },
};
