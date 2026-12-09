import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import {
  createLayout,
  openResource,
  serializeLayout,
  parseLayout,
  type Resource,
} from "../src/layout.ts";
import { shell } from "../src/shell.ts";

const meta: Meta = { title: "Content" };
export default meta;
export const TabsAndSplits: StoryObj = {
  render: () => {
    const frame = shell();
    const values = new Map<string, string>();
    const keep = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const session: Resource = { kind: "session", machine: "fixture", id: "session-a" };
    const terminal: Resource = { kind: "terminal", machine: "fixture", id: "terminal-a" };
    const state = element("script", { type: "application/json", className: "layout-state" });
    let mounts = 0;
    const fixture = content(frame, {
      keep,
      key: "fixture.layout",
      label: (resource) =>
        resource.kind === "session"
          ? "Session A"
          : resource.kind === "file"
            ? resource.path
            : resource.id === "terminal-a"
              ? "Terminal A"
              : "Terminal B",
      selected() {},
      changed(layout) {
        state.textContent = serializeLayout(layout);
      },
      async mount(resource, pane) {
        const view = element("textarea", {
          ariaLabel: "Fixture input",
          value: resource.kind === "session" ? "Session A" : "Terminal B",
        });
        view.dataset.mountId = String(++mounts);
        view.dataset.resourceId = resource.kind === "file" ? resource.path : resource.id;
        pane.center.append(view);
        pane.details.textContent = resource.kind;
        pane.describes(true);
        return {
          close() {
            view.remove();
          },
          focus() {
            view.focus();
          },
        };
      },
    });
    const reset = () => {
      fixture.replace(
        openResource(openResource(createLayout(), session, { tab: "t1", pane: "p1" }), terminal, {
          tab: "t2",
          pane: "p2",
        }),
      );
    };
    for (const [name, run] of [
      ["Open session A", () => fixture.open(session)],
      ["Open terminal B", () => fixture.open({ ...terminal, id: "terminal-b" })],
      ["Reset layout", reset],
      ["Refresh layout", () => fixture.refresh()],
      [
        "Restore layout",
        () => {
          const saved = keep.getItem("fixture.layout");
          fixture.hide();
          fixture.replace(parseLayout(saved));
          fixture.show();
        },
      ],
    ] as const) {
      const button = element("button", { type: "button" }, name);
      button.addEventListener("click", run);
      frame.sidebar.append(button);
    }
    reset();
    frame.element.append(state);
    frame.element.dataset.layoutReady = "true";
    return frame.element;
  },
};
