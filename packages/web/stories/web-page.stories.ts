import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, within } from "storybook/test";
import { element } from "../src/dom.ts";
import { type PageHeard, type PageParts, pageView } from "../src/web-page.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

export default { title: "Web page" } satisfies Meta;

const AT = "http://localhost:5173/";

/** A page whose drawing only notes what it is asked. */
function drawn(parts: Partial<PageParts> = {}) {
  const asked: string[] = [];
  const told: { heard?: PageHeard } = {};
  const frame = framed();
  inWindow(frame, SHOWN, "Web page", (pane) => {
    const view = pageView(
      {
        url: AT,
        machine: "attic",
        moved: ({ url, title }) => asked.push(`moved ${url} ${title ?? ""}`.trim()),
        opens: (url) => asked.push(`opens ${url}`),
        reaches: (url) => url.startsWith("https:"),
        browse: (url) => asked.push(`browses ${url}`),
        ...parts,
      },
      (_, heard) => {
        told.heard = heard;
        return {
          element: element("div", { className: "web-page-room", tabIndex: -1 }, "The page"),
          go: (url) => asked.push(`goes ${url}`),
          step: (step) => asked.push(step),
          focus() {},
          close() {},
        };
      },
    );
    pane.center.append(view.element);
    frame.element.addEventListener("linked", () => view.relinked());
    return { close: () => view.close() };
  });
  return { element: frame.element, asked, heard: () => told.heard as PageHeard };
}

let page: ReturnType<typeof drawn>;
const render = () => {
  page = drawn();
  return page.element;
};
const linked = () => page.element.dispatchEvent(new Event("linked"));

/** The address follows the page, and what is typed in it leads the page, or the system's browser. */
export const Address: StoryObj = {
  render,
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole<HTMLInputElement>("textbox", {
      name: "Address",
    });
    page.heard().at(`${AT}next`, false);
    await expect(field.value).toBe(`${AT}next`);
    await userEvent.clear(field);
    await userEvent.type(field, "localhost:4000/a{Enter}");
    await userEvent.clear(field);
    await userEvent.type(field, "https://example.com/{Enter}");
    await expect(page.asked).toEqual([
      `moved ${AT}next`,
      "moved http://localhost:4000/a",
      "goes http://localhost:4000/a",
      "browses https://example.com/",
    ]);
  },
};

/** A page that did not open is asked for again once its machine is linked, and one that did is left. */
export const NotOpened: StoryObj = {
  render,
  play: async ({ canvasElement }) => {
    linked();
    await expect(page.asked).toEqual(["again"]);
    page.heard().at(AT, false);
    linked();
    await expect(page.asked).toEqual(["again"]);
    page.heard().failed("its machine is not linked");
    await within(canvasElement).findByText(/its machine is not linked/);
    linked();
    await expect(page.asked).toEqual(["again", "again"]);
  },
};
