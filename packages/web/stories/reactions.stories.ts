import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { element } from "../src/dom.ts";
import { followReactions } from "../src/reactions.ts";

export default { title: "Reactions" } satisfies Meta;

let followed: AbortController | undefined;

/** Things to do, one of them slow, and what is measured of doing them. */
export const Measured: StoryObj = {
  render: () => {
    followed?.abort();
    followed = new AbortController();
    const told = element("output", { className: "told" });
    let busy = false;
    const reactions = followReactions({
      busy: () => busy,
      async tell(measured) {
        for (const one of measured) told.append(element("div", {}, JSON.stringify(one)));
      },
      signal: followed.signal,
      every: 100,
    });
    const tab = element("button", { type: "button", className: "content-tab" }, "A tab");
    const slow = element("button", { type: "button", className: "button" }, "Work for 80 ms");
    slow.addEventListener("click", () => {
      busy = true;
      const until = performance.now() + 80;
      while (performance.now() < until);
    });
    const field = element("input", { ariaLabel: "Prompt" });
    field.addEventListener("keydown", (event) => {
      if (event.key === "F2") reactions.does("tab.next");
    });
    const terminal = element("textarea", { className: "term-input", ariaLabel: "A terminal" });
    told.addEventListener("menu", () => reactions.does("tab.prev"));
    told.addEventListener("next", () => reactions.does("pane.next"));
    return element(
      "div",
      {},
      tab,
      element("div", { className: "details" }, slow),
      field,
      terminal,
      told,
    );
  },
};
