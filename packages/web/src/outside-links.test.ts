import { expect, it } from "vitest";
import { openLinksOutside, openLocalLinks } from "./outside-links.ts";

const PAGE = "tauri://localhost";

/** A press whose target lies in `path`, the innermost first. */
class Press extends Event {
  readonly #path: EventTarget[];
  constructor(
    path: object[],
    type: "click" | "auxclick" = "click",
    readonly button = 0,
  ) {
    super(type, { cancelable: true });
    this.#path = path.map((one) => Object.assign(new EventTarget(), one));
  }
  override composedPath(): EventTarget[] {
    return this.#path;
  }
}

function page() {
  const view = new EventTarget();
  const opened: string[] = [];
  const press = (event: Event) => {
    view.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const listen = () => openLinksOutside(view, PAGE, (url) => opened.push(url));
  return { view, opened, press, listen };
}

it("opens a link that leaves the page outside it, whatever is pressed within the link", () => {
  const { opened, press, listen } = page();
  listen();
  expect(press(new Press([{}, { href: "https://example.com/pull/12" }, {}]))).toBe(true);
  expect(press(new Press([{ href: "http://localhost:5173/" }]))).toBe(true);
  expect(opened).toEqual(["https://example.com/pull/12", "http://localhost:5173/"]);
});

it("opens a link pressed with the middle button, and none whose menu is asked for", () => {
  const { opened, press, listen } = page();
  listen();
  const link = [{ href: "https://example.com/" }];
  expect(press(new Press(link, "auxclick", 1))).toBe(true);
  expect(press(new Press(link, "auxclick", 2))).toBe(false);
  expect(opened).toEqual(["https://example.com/"]);
});

it("leaves the page's own places, and a press on no link, to the page", () => {
  const { opened, press, listen } = page();
  listen();
  expect(press(new Press([{ href: `${PAGE}/#/session/a` }]))).toBe(false);
  expect(press(new Press([{}]))).toBe(false);
  expect(opened).toEqual([]);
});

it("leaves the page's own places to it where the app serves the page over HTTP", () => {
  const view = new EventTarget();
  const opened: string[] = [];
  openLinksOutside(view, "http://tauri.localhost", (url) => opened.push(url));
  view.dispatchEvent(new Press([{ href: "http://tauri.localhost/#/new" }]));
  expect(opened).toEqual([]);
});

it("opens no link twice that what it is drawn in already opened", () => {
  const { view, opened, press, listen } = page();
  view.addEventListener("click", (event) => event.preventDefault());
  listen();
  press(new Press([{ href: "https://example.com/" }]));
  expect(opened).toEqual([]);
});

it("hands on what a machine serves to itself, telling a press that asks for the browser", () => {
  const { view, press } = page();
  const local: [string, boolean][] = [];
  openLocalLinks(view, (url, outside) => local.push([url, outside]));
  const link = [{ href: "http://localhost:5173/" }];
  expect(press(new Press(link))).toBe(true);
  expect(press(new Press(link, "auxclick", 1))).toBe(true);
  expect(press(Object.assign(new Press(link), { metaKey: true }))).toBe(true);
  expect(press(new Press([{ href: "https://example.com/" }]))).toBe(false);
  expect(local).toEqual([
    ["http://localhost:5173/", false],
    ["http://localhost:5173/", true],
    ["http://localhost:5173/", true],
  ]);
});
