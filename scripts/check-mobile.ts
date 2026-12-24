// Phone geometry and touch navigation, opened from static files in a VM.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  await mkdir("dist/shots", { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=page--session-with-overview&viewMode=story&globals=theme:light`);
  await page.waitForSelector("adroit-chat");
  assert.equal(
    await page.locator(".sidebar").isVisible(),
    false,
    "the tree must not cover a phone's conversation on opening",
  );
  assert.equal(
    await page.locator(".details").isVisible(),
    false,
    "Details must not cover a phone's conversation on opening",
  );
  const tree = page.getByRole("button", { name: "Show or hide the tree", exact: true });
  const details = page.getByRole("button", { name: "Show or hide the details", exact: true });
  for (const control of [
    tree,
    details,
    page.getByRole("link", { name: "Settings", exact: true }),
  ]) {
    const box = await control.boundingBox();
    assert.ok(
      box && box.width >= 44 && box.height >= 44,
      "header touch targets must be at least 44px",
    );
  }
  await page.screenshot({ path: "dist/shots/mobile-conversation.png" });
  await tree.tap();
  assert.equal(await page.locator(".sidebar").isVisible(), true);
  assert.equal(await page.locator(".details").isVisible(), false);
  await page.screenshot({ path: "dist/shots/mobile-sessions.png" });
  await details.tap();
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  assert.equal(await page.locator(".details").isVisible(), true);
  await page.screenshot({ path: "dist/shots/mobile-details.png" });
  const scrim = page.getByRole("button", { name: "Close side panel", exact: true });
  await scrim.tap({ position: { x: 8, y: 80 } });
  assert.equal(await page.locator(".details").isVisible(), false);
  await page.evaluate(() => {
    const root = document.documentElement;
    root.style.setProperty("--safe-top", "47px");
    root.style.setProperty("--safe-bottom", "34px");
    root.style.setProperty("--safe-left", "0px");
    root.style.setProperty("--safe-right", "0px");
  });
  const header = await page.locator(".header").boundingBox();
  assert.ok(header && header.y >= 47, "the header must clear the status bar");
  const body = await page.locator(".app-body").boundingBox();
  assert.ok(body && body.y + body.height <= 844 - 34, "the content must clear the home indicator");
  await page.screenshot({ path: "dist/shots/mobile-safe-area.png" });
  await page.locator("adroit-chat .draft textarea").focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error("missing visual viewport");
    Object.defineProperty(viewport, "height", { value: 420, configurable: true });
    Object.defineProperty(viewport, "offsetTop", { value: 24, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  const composer = await page.locator("adroit-chat .composer").boundingBox();
  assert.ok(
    composer && composer.y + composer.height <= 444 && composer.y + composer.height > 444 - 34,
    "the composer must sit on the keyboard, with no room left for the home indicator it covers",
  );
  await page.screenshot({ path: "dist/shots/mobile-keyboard.png" });
  // iOS still reports the pan and the shorter height after its keyboard closes.
  await page.locator("adroit-chat .draft textarea").blur();
  await page.waitForFunction(
    () => document.querySelector(".app")?.getBoundingClientRect().height === 844,
  );
  assert.equal(
    await page.locator(".app").evaluate((app) => app.getBoundingClientRect().top),
    0,
    "the page must return to the top once the keyboard has closed",
  );
  await page.evaluate(() => {
    if (!window.visualViewport) return;
    Reflect.deleteProperty(window.visualViewport, "height");
    Reflect.deleteProperty(window.visualViewport, "offsetTop");
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-left", "47px");
    document.documentElement.style.setProperty("--safe-right", "47px");
    document.documentElement.style.setProperty("--safe-top", "0px");
    document.documentElement.style.setProperty("--safe-bottom", "21px");
  });
  const landscape = await page.locator(".header").boundingBox();
  assert.ok(
    landscape && landscape.x >= 47 && landscape.x + landscape.width <= 797,
    "landscape controls must clear both cutouts",
  );
  for (const width of [320, 390, 760, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${base}?id=page--settings-details-panel&viewMode=story&globals=theme:light`);
    await page.waitForSelector('[data-key="card-machine"]');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      `settings must not overflow at ${width}px`,
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?id=page--settings-details-touch&viewMode=story&globals=theme:light`);
  await page.locator('[data-key="card-usage"]').tap();
  assert.equal(
    await page.getByRole("combobox", { name: "Placed in" }).inputValue(),
    "foot",
    "tapping a placed component edits it without moving it out of the foot",
  );
  await page.getByRole("button", { name: "Take Usage out", exact: true }).tap();
  await page.getByRole("button", { name: "Usage", exact: true }).tap();
  assert.equal(
    await page.locator('.dl-area[data-slot="0"] [data-key="slot-usage"]').count(),
    1,
    "a phone can place a component by tapping instead of dragging or pressing Enter",
  );
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(`${base}?id=page--session-with-overview&viewMode=story&globals=theme:light`);
  await page.waitForSelector("adroit-chat");
  await tree.tap();
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  assert.equal(await page.locator(".details").isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".details").waitFor({ state: "hidden" });
  await tree.tap();
  assert.equal(await page.locator(".sidebar").isVisible(), true);
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.locator(".sidebar").waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".sidebar").isVisible(),
    false,
    "phone choices must not replace the desktop's hidden tree",
  );
  assert.equal(
    await page.locator(".details").isVisible(),
    true,
    "returning wide restores the desktop's Details panel",
  );
  const overlayFailures: string[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?id=screens--choosing-a-folder&viewMode=story&globals=theme:light`);
  await page.waitForSelector("dialog[open]");
  await page.locator("dialog[open] input").first().focus();
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-top", "47px");
    document.documentElement.style.setProperty("--safe-bottom", "34px");
    const viewport = window.visualViewport;
    if (!viewport) throw new Error("missing visual viewport");
    Object.defineProperty(viewport, "height", { value: 420, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  const dialog = await page.locator("dialog[open]").boundingBox();
  console.log({ dialog });
  if (!dialog || dialog.y < 47 || dialog.y + dialog.height > 420)
    overlayFailures.push("the folder dialog must stay above the keyboard");
  await page.goto(`${base}?id=screens--phone-session-menu&viewMode=story&globals=theme:light`);
  await page.getByRole("button", { name: "Session menu", exact: true }).waitFor();
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-top", "47px");
    document.documentElement.style.setProperty("--safe-bottom", "34px");
  });
  await page.getByRole("button", { name: "Session menu", exact: true }).tap();
  const menu = await page.locator(".context-menu").boundingBox();
  console.log({ menu });
  if (!menu || menu.y < 47 || menu.y + menu.height > 810)
    overlayFailures.push("the window menu must stay within the safe area");
  await page.screenshot({ path: "dist/shots/mobile-session-menu.png" });
  const labelGaps = await page.locator(".context-item").evaluateAll((items) =>
    items.map((item) => {
      const picture = item.querySelector(".context-icon");
      const label = picture?.nextSibling;
      if (!picture || !label) throw new Error("missing icon or label");
      const text = document.createRange();
      text.selectNodeContents(label);
      return text.getBoundingClientRect().left - picture.getBoundingClientRect().right;
    }),
  );
  console.log({ labelGaps });
  if (labelGaps.length === 0 || labelGaps.some((gap) => gap < 0 || gap > 16))
    overlayFailures.push("every label of the window menu must stand beside its icon");
  assert.deepEqual(overlayFailures, []);
  await page.goto(`${base}?id=page--phone-wide-messages&viewMode=story&globals=theme:light`);
  await page.waitForSelector("adroit-chat .parts-inner");
  await page.waitForTimeout(200);
  const horizontal = await page.evaluate(() => {
    const chat = document.querySelector("adroit-chat");
    const parts = chat?.shadowRoot?.querySelector<HTMLElement>(".parts");
    if (!parts) throw new Error("missing transcript");
    parts.scrollLeft = 100;
    return {
      transcriptWidth: parts.clientWidth,
      contentWidth: parts.scrollWidth,
      left: parts.scrollLeft,
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    };
  });
  console.log({ horizontal });
  const touch = await page.context().newCDPSession(page);
  const table = page.locator("adroit-chat table").first();
  await table.scrollIntoViewIfNeeded();
  await table.evaluate((element) => {
    element.scrollLeft = 0;
  });
  const tableBox = await table.boundingBox();
  if (!tableBox) throw new Error("missing wide table");
  const dragY = tableBox.y + tableBox.height * 0.75;
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 250, y: dragY }],
  });
  for (let at = 1; at <= 10; at++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 250 - at * 15, y: dragY }],
    });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const tableLeft = await table.evaluate((element) => element.scrollLeft);
  console.log({ tableLeft });
  assert.ok(tableLeft > 0, "a wide table must remain horizontally scrollable by touch");
  const afterTable = await page.locator("adroit-chat .parts").evaluate((element) => ({
    transcript: element.scrollLeft,
    page: document.documentElement.scrollLeft,
    body: document.body.scrollLeft,
  }));
  assert.deepEqual(
    afterTable,
    { transcript: 0, page: 0, body: 0 },
    "scrolling a table must not move the conversation or the page",
  );
  await table.screenshot({ path: "dist/shots/phone-table-scrolled.png" });
  const tool = page.locator('adroit-chat details[data-entry="wide-output"]');
  if (!(await tool.evaluate((element) => (element as HTMLDetailsElement).open)))
    await tool.locator(":scope > summary").click();
  const output = tool.locator(".tool-box");
  const noWrap = output.getByRole("button", { name: "No wrap", exact: true });
  if (await noWrap.isVisible()) await noWrap.click();
  const code = output.locator(".section.scroll pre code").first();
  await code.scrollIntoViewIfNeeded();
  const codeBox = await code.boundingBox();
  if (!codeBox) throw new Error("missing wide code output");
  const codeY = codeBox.y + Math.min(codeBox.height / 2, 20);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 250, y: codeY }],
  });
  for (let at = 1; at <= 10; at++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 250 - at * 15, y: codeY }],
    });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.ok(
    await code.evaluate((element) => element.scrollLeft > 0),
    "wide tool output must remain horizontally scrollable by touch",
  );
  assert.equal(
    await page.locator("adroit-chat .parts").evaluate((element) => element.scrollLeft),
    0,
  );
  await output.screenshot({ path: "dist/shots/phone-code-scrolled.png" });
  await page.locator("adroit-chat .parts").evaluate((element) => {
    element.scrollTop = 0;
  });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 195, y: 500 }],
  });
  for (let at = 1; at <= 10; at++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 195, y: 500 - at * 20 }],
    });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction(
    () =>
      (document.querySelector("adroit-chat")?.shadowRoot?.querySelector(".parts")?.scrollTop ?? 0) >
      0,
  );
  const edit = page.locator('adroit-chat details[data-entry="wide-path"]');
  if (!(await edit.evaluate((element) => (element as HTMLDetailsElement).open)))
    await edit.locator(":scope > summary").click();
  await edit.locator(".tool-box").waitFor();
  await page.locator("adroit-chat .parts").evaluate((element) => {
    element.scrollTop = 0;
  });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 300, y: 500 }],
  });
  for (let at = 1; at <= 14; at++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 300 - at * 13, y: 500 - at * 15 }],
    });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction(
    () =>
      (document.querySelector("adroit-chat")?.shadowRoot?.querySelector(".parts")?.scrollTop ?? 0) >
      0,
  );
  assert.equal(
    await page.locator("adroit-chat .parts").evaluate((element) => element.scrollLeft),
    0,
    "a slanted drag must scroll the conversation down without moving it sideways",
  );
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: 155, y: 26, id: 1 },
      { x: 235, y: 26, id: 2 },
    ],
  });
  for (let at = 1; at <= 10; at++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: 155 - at * 5, y: 26, id: 1 },
        { x: 235 + at * 5, y: 26, id: 2 },
      ],
    });
    await page.waitForTimeout(20);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  // The conversation sizes its own text instead, which check-touch.ts checks.
  await page.waitForFunction(() => (window.visualViewport?.scale ?? 1) > 1);
  await touch.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await touch.detach();
  const prompt = page.locator("adroit-chat .draft textarea");
  await prompt.tap();
  await prompt.fill("A touch prompt");
  assert.equal(
    await prompt.inputValue(),
    "A touch prompt",
    "tapping and editing the prompt must stay usable",
  );
  const displaced = await page.evaluate(() => {
    const wide = document.createElement("div");
    wide.style.cssText = "width:200vw;height:1px";
    document.body.append(wide);
    document.body.scrollLeft = 100;
    const left = document.body.scrollLeft;
    wide.remove();
    document.body.scrollLeft = 0;
    return left;
  });
  assert.equal(displaced, 0, "an oversized overlay must not make the phone's body pan sideways");
  assert.equal(
    horizontal.left,
    0,
    "long messages must not make the whole conversation scroll sideways",
  );
  assert.equal(
    horizontal.pageWidth,
    horizontal.viewportWidth,
    "long messages must not widen the phone workspace",
  );
  // Only iOS limits the zoom, so the page is told it runs there.
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS) as (name: string, value: string) => boolean;
    CSS.supports = (name: string, value?: string) =>
      name === "-webkit-touch-callout" || supports(name, value as string);
  });
  await page.goto(`${base}?id=page--session-with-overview&viewMode=story&globals=theme:light`);
  await page.waitForSelector("adroit-chat");
  const limited = () =>
    page.evaluate(() =>
      /maximum-scale=1\b/.test(
        document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? "",
      ),
    );
  // The story clicks a row as it opens, which could have led to a field.
  await page.waitForTimeout(1000);
  assert.equal(await limited(), false, "the page is zoomable until something is typed in");
  await page.evaluate(() => {
    document.addEventListener(
      "focus",
      () => {
        document.body.dataset.limitedAtFocus = String(
          document
            .querySelector<HTMLMetaElement>('meta[name="viewport"]')
            ?.content.includes("maximum-scale=1"),
        );
      },
      { capture: true, once: true },
    );
  });
  await page.locator("adroit-chat .draft textarea").tap();
  assert.equal(
    await page.evaluate(() => document.body.dataset.limitedAtFocus),
    "true",
    "iOS must find the limit when the prompt takes the focus, or it zooms in",
  );
  await page.waitForTimeout(700);
  assert.equal(await limited(), true, "the limit stays while typing");
  await page.locator("adroit-chat .draft textarea").blur();
  await page.waitForTimeout(100);
  assert.equal(await limited(), false, "the page is zoomable again after typing");
  await page.locator("adroit-chat .draft textarea").focus();
  assert.equal(await limited(), true, "a prompt focused without a tap is not zoomed into either");
  await page.locator("adroit-chat .draft textarea").blur();
  await page.locator("adroit-chat .parts").focus();
  await page.waitForTimeout(700);
  assert.equal(await limited(), false, "reading the conversation leaves the page zoomable");
  await page.keyboard.press("i");
  await page.waitForTimeout(700);
  assert.equal(await limited(), true, "a prompt focused by a key is not zoomed into either");
  console.log("Phone navigation, touch targets and safe-area checks passed");
} finally {
  await browser.close();
}
