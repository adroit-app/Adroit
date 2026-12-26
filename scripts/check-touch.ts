// Checks what is done by moving fingers over the page, with real touches in a real browser.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

type Point = { x: number; y: number };

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  await mkdir("dist/shots", { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  const touch = await page.context().newCDPSession(page);
  const open = (story: string) =>
    page.goto(`${base}?id=${story}&viewMode=story&globals=theme:light`);
  /**
   * Sends what one finger does, each `ms` after it began. The events say so
   * themselves, as a busy machine sends them later than it means to and a
   * finger late to move is taken for one that rests.
   */
  const finger = () => {
    const began = Date.now() / 1000;
    return (type: "touchStart" | "touchMove" | "touchEnd", ms: number, touchPoints: Point[]) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints, timestamp: began + ms / 1000 });
  };
  /** Moves a finger from `from` by `x`, `y`, and lets it go unless `held`. */
  const drag = async (from: Point, x: number, y: number, held = false) => {
    const send = finger();
    await send("touchStart", 0, [from]);
    for (let at = 1; at <= 10; at++) {
      await send("touchMove", at * 16, [{ x: from.x + (x * at) / 10, y: from.y + (y * at) / 10 }]);
      await page.waitForTimeout(16);
    }
    if (!held) await send("touchEnd", 160, []);
    return () => send("touchEnd", 160, []);
  };

  const list = ".sidebar-trees .list-rows";
  const row = (key: string) => page.locator(`${list} > [data-key="${key}"]`);
  const actions = page.locator(".row-swipe");
  const middle = async (key: string): Promise<Point> => {
    const box = await row(key).boundingBox();
    if (!box) throw new Error(`no row ${key}`);
    return { x: box.x + box.width * 0.7, y: box.y + box.height / 2 };
  };
  const swipe = async (key: string, x: number, y = 0) => drag(await middle(key), x, y);
  const offered = () => actions.getByRole("button").allInnerTexts();
  const told = () => page.locator("output.center-content").textContent();
  const RUNNING = "session:c8wd";
  const tree = async () => {
    await open("tree--starting-width");
    await page
      .getByTitle(/Show or hide the tree/)
      .first()
      .click();
    await row(RUNNING).waitFor();
    await row(RUNNING).scrollIntoViewIfNeeded();
  };

  await tree();
  await swipe(RUNNING, -120);
  assert.deepEqual(
    await offered(),
    ["More", "Sleep", "Close"],
    "a swiped session offers its actions",
  );
  assert.equal(await told(), "", "a swipe opens nothing");
  await page.waitForTimeout(250);
  const [rowBox, stopBox] = [
    await row(RUNNING).boundingBox(),
    await actions.getByRole("button", { name: "Sleep" }).boundingBox(),
  ];
  assert.ok(rowBox && stopBox);
  assert.ok(stopBox.width >= 44 && stopBox.height >= 44, "the actions are wide enough to tap");
  assert.ok(Math.abs(stopBox.y - rowBox.y) < 1, "the actions stand beside their row");
  assert.ok(stopBox.x >= rowBox.x + rowBox.width, "the row does not cover its actions");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
    "a swiped row does not widen the page",
  );
  await page.screenshot({ path: "dist/shots/touch-row-swiped.png" });

  await page.touchscreen.tap(rowBox.x + 60, rowBox.y + 20);
  await actions.waitFor({ state: "detached" });
  assert.equal(await told(), "", "a tap beside the actions only puts them away");
  await row(RUNNING).tap();
  assert.equal(await told(), `Show #/session/c8wd`, "the row opens again after that");

  await tree();
  await swipe(RUNNING, -120);
  await page.getByPlaceholder("Filter").fill("map");
  await page.waitForTimeout(50);
  assert.deepEqual(
    await offered(),
    ["More", "Sleep", "Close"],
    "the actions stay as the tree is redrawn",
  );
  await actions.getByRole("button", { name: "Sleep" }).tap();
  await actions.waitFor({ state: "detached" });
  await page.locator(`${list} > [data-key="${RUNNING}"][data-stage="resting"]`).waitFor();
  await swipe(RUNNING, -120);
  assert.deepEqual(await offered(), ["More", "Close"], "a sleeping session is closed instead");
  await actions.getByRole("button", { name: "Close" }).tap();
  await actions.waitFor({ state: "detached" });
  await page.locator(`${list} > [data-key="${RUNNING}"][data-stage="closed"]`).waitFor();
  await swipe(RUNNING, -120);
  assert.deepEqual(await offered(), ["More", "Delete…"], "a closed session is deleted instead");
  await actions.getByRole("button", { name: "Delete…" }).tap();
  await page.locator("dialog[open]").waitFor();

  await tree();
  await swipe(RUNNING, -120);
  await actions.getByRole("button", { name: "More" }).tap();
  await page.getByRole("menuitem", { name: "Rename" }).waitFor();
  await actions.waitFor({ state: "detached" });

  await tree();
  await swipe(RUNNING, -30);
  await actions.waitFor({ state: "detached" });
  assert.equal(await told(), "", "a short swipe springs back and opens nothing");
  await swipe(RUNNING, 120);
  assert.equal(await actions.count(), 0, "a swipe to the right offers nothing");
  await swipe("terminal:t3", -120);
  assert.deepEqual(await offered(), ["More", "Stop"], "a swiped terminal offers its actions");
  await swipe(RUNNING, -120);
  await page.waitForTimeout(250);
  assert.equal(await actions.count(), 1, "one row at a time shows its actions");
  await swipe("workspace:/Users/me/src/weather-map", -120);
  await page.waitForTimeout(250);
  assert.equal(await actions.count(), 0, "a workspace, which has its own menu button, offers none");

  await tree();
  const trees = page.locator(".sidebar-trees");
  await trees.evaluate((element) => {
    element.scrollTop = 0;
  });
  await drag({ x: 150, y: 600 }, -40, -250);
  await page.waitForFunction(
    () => (document.querySelector(".sidebar-trees")?.scrollTop ?? 0) > 0,
    undefined,
    { timeout: 2000 },
  );
  assert.equal(await actions.count(), 0, "scrolling the tree swipes no row");

  const shows = async (expected: string, why: string) =>
    assert.equal(await page.locator(".layout-shown").textContent(), expected, why);
  const focused = () => page.evaluate(() => document.activeElement?.tagName);
  const pane = { x: 300, y: 600 };
  await open("tree-open--from-the-tree");
  const sessions = page.locator(`${list} > a.session[data-key]`);
  await sessions.first().waitFor({ state: "attached" });
  const [a, b, c] = await sessions.evaluateAll((all) =>
    all.map((one) => {
      one.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }),
      );
      return (one as HTMLElement).dataset.session;
    }),
  );
  const rest = (await page.locator(".layout-shown").textContent())?.split(" ").slice(0, -1);
  assert.ok(a && b && c && rest);
  const names = [...rest, (await page.locator(".layout-shown").textContent())?.split("*")[1]];
  const at = (chosen: number) =>
    names.map((name, nth) => (nth === chosen ? `*${name}` : name)).join(" ");
  const last = names.length - 1;
  await shows(at(last), "every session has a tab, the last one shown");
  await drag(pane, -150, 10);
  await shows(at(last), "a swipe goes no further than the last tab");
  await drag({ x: 100, y: 600 }, 150, 10);
  await shows(at(last - 1), "a swipe to the right shows the tab before");
  assert.notEqual(await focused(), "TEXTAREA", "a swipe opens no keyboard");
  await drag(pane, -150, 10);
  await shows(at(last), "a swipe to the left shows the next tab");
  await drag({ x: 100, y: 600 }, 60, 150);
  await shows(at(last), "a slanted drag changes no tab");
  await drag({ x: 10, y: 600 }, 200, 0);
  await shows(at(last), "a drag from the window's edge is left to the system");
  for (let left = last; left > 0; left--) await drag({ x: 100, y: 600 }, 150, 0);
  await shows(at(0), "the first tab is reached");
  await drag({ x: 100, y: 600 }, 150, 0);
  await shows(at(0), "a swipe goes no further than the first tab");

  await open("content--kept-chat");
  const kept = page.locator("adroit-chat");
  await kept.getByText("Paragraph 119").waitFor();
  const inTabs = (name: string, why: string) =>
    page
      .locator('.content-tab[aria-selected="true"]', { hasText: name })
      .waitFor({ timeout: 2000 })
      .catch(() => assert.fail(why));
  /** Moves a finger over the conversation along `path`, which takes 0 to 1, in `ms`. */
  const over = async (path: (at: number) => Point, ms: number, moved?: () => Promise<unknown>) => {
    const from = { x: 290, y: 400 };
    const send = finger();
    await send("touchStart", 0, [from]);
    for (let step = 1; step <= 10; step++) {
      const by = path(step / 10);
      await send("touchMove", (ms * step) / 10, [{ x: from.x + by.x, y: from.y + by.y }]);
      if (step === 2) await moved?.();
      await page.waitForTimeout(ms / 10);
    }
    await send("touchEnd", ms, []);
  };
  const back = async () => {
    await page.locator(".content-tab", { hasText: "Conversation" }).first().click();
    await inTabs("Conversation", "the conversation is shown again");
  };
  await over((at) => ({ x: -150 * at, y: 5 * at }), 160);
  await inTabs("Other", "a swipe over the conversation shows the next tab");
  await back();
  await over((at) => ({ x: -150 * at * at, y: 45 * at }), 160);
  await inTabs("Other", "a swipe that sets off slanted, as a thumb's does, shows the next tab");
  await back();
  await over((at) => ({ x: -45 * at, y: 3 * at }), 80);
  await inTabs("Other", "a short flick shows the next tab");
  await back();
  await over(
    (at) => ({ x: -150 * at, y: 5 * at }),
    160,
    () =>
      page.evaluate(() => {
        let under = document.elementFromPoint(290, 400);
        for (let root = under?.shadowRoot; root; root = under?.shadowRoot)
          under = root.elementFromPoint(290, 400);
        under?.replaceWith(under.cloneNode(true));
      }),
  );
  await inTabs("Other", "a swipe goes on as the words under the finger are drawn afresh");
  await back();
  await over((at) => ({ x: -45 * at, y: 3 * at }), 700);
  await over((at) => ({ x: -40 * at, y: 150 * at }), 160);
  await inTabs("Conversation", "a short slow drag and a scroll change no tab");

  await open("page--session-with-overview");
  await page
    .getByTitle(/Show or hide the details/)
    .first()
    .click();
  const chosen = () => page.locator(".details .panel-tab.active").getAttribute("title");
  const titles = await page
    .locator(".details .panel-tabs > .panel-tab")
    .evaluateAll((all) => all.map((one) => (one as HTMLElement).title));
  await page.locator(`.details .panel-tab[title="${titles[0]}"]`).click();
  await drag({ x: 300, y: 700 }, -150, 0);
  assert.equal(await chosen(), titles[1], "a swipe to the left shows the details' next tab");
  await page.screenshot({ path: "dist/shots/touch-details-swiped.png" });
  await drag({ x: 100, y: 700 }, 150, 0);
  assert.equal(await chosen(), titles[0], "a swipe to the right shows the one before");
  const pageZoom = () => page.evaluate(() => window.visualViewport?.scale);
  /** Parts two fingers about `at` from `from` pixels apart to `to`. */
  const pinch = async (at: Point, from: number, to: number) => {
    const fingers = (apart: number) => [
      { x: at.x - apart / 2, y: at.y, id: 1 },
      { x: at.x + apart / 2, y: at.y, id: 2 },
    ];
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: fingers(from),
    });
    for (let step = 1; step <= 10; step++) {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: fingers(from + ((to - from) * step) / 10),
      });
      await page.waitForTimeout(16);
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(100);
  };

  await open("page--phone-wide-messages");
  const chat = page.locator("adroit-chat");
  await chat.locator("table").first().waitFor();
  const textSize = () =>
    chat
      .locator(".parts p")
      .first()
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  const before = await textSize();
  await pinch({ x: 195, y: 400 }, 100, 150);
  assert.ok(Math.abs((await textSize()) / before - 1.5) < 0.05, "a pinch sizes the text with it");
  assert.equal(await pageZoom(), 1, "pinching the conversation does not zoom the page");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
    "larger text does not widen the page",
  );
  await page.screenshot({ path: "dist/shots/touch-chat-pinched.png" });
  await chat.locator(".draft textarea").fill("hello");
  const send = await chat.getByRole("button", { name: /^Send/ }).boundingBox();
  assert.ok(send && send.x + send.width <= 390, "larger text leaves Send within reach");
  await pinch({ x: 195, y: 400 }, 150, 100);
  assert.ok(Math.abs((await textSize()) / before - 1) < 0.05, "a pinch back sizes it back");

  for (const [story, drawn] of [
    ["content--markdown-previewed", ".markdown"],
    ["content--image-previewed", "img"],
  ] as const) {
    await open(story);
    const shown = page.locator(`.file-view > .content > ${drawn}`);
    await shown.waitFor();
    await page.waitForTimeout(200);
    const heading = drawn === "img" ? shown : shown.locator("h1");
    const height = async () => (await heading.boundingBox())?.height ?? 0;
    const small = await height();
    const box = await shown.boundingBox();
    assert.ok(box && small > 0);
    const about = { x: 195, y: box.y + box.height / 2 };
    await pinch(about, 100, 200);
    assert.ok(Math.abs((await height()) / small - 2) < 0.1, `a pinch sizes ${drawn}`);
    assert.equal(await pageZoom(), 1, `pinching ${drawn} does not zoom the page`);
    if (drawn === "img") {
      const large = await shown.boundingBox();
      assert.ok(large);
      assert.ok(
        Math.abs(large.x + large.width / 2 - about.x) < 3,
        "what is between the fingers stays there",
      );
    }
    await page.screenshot({ path: `dist/shots/touch-${story}.png` });
  }

  console.log("Touch checks passed");
} finally {
  await browser.close();
}
