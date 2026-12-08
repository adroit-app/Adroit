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
