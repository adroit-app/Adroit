// Checks what is measured of the window's reactions, in a real browser.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

interface Measured {
  what: string;
  busy: boolean;
  shown: number[];
  work?: number[];
}

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage();
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=reactions--measured&viewMode=story&globals=theme:light`);
  const told = async (count: number): Promise<Measured[]> => {
    const lines = page.locator(".told > div");
    await lines.nth(count - 1).waitFor();
    return (await lines.allTextContents()).map((line) => JSON.parse(line));
  };
  await page.getByText("A tab").click();
  const [tab] = await told(1);
  assert.equal(tab?.what, "tab.show", "a click is named after what it does");
  assert.equal(tab.busy, false);
  assert.equal(tab.shown.length, 1);

  await page.getByLabel("Prompt").click();
  await told(2);
  await page.getByLabel("Prompt").press("a");
  assert.equal((await told(3))[2]?.what, "type", "a key that writes is named after writing");
  await page.getByLabel("Prompt").press("ArrowLeft");
  await page.getByLabel("Prompt").press("F2");
  const keyed = await told(4);
  assert.equal(keyed.length, 4, "a key that does nothing with a name is not kept");
  assert.equal(keyed[3]?.what, "tab.next", "a key that runs an action is named after it");

  await page.getByText("Work for 80 ms").click();
  const slow = (await told(5))[4];
  assert.equal(slow?.what, "details.click");
  assert.equal(slow.busy, true, "what agents do meanwhile is told");
  assert.ok((slow.work?.[0] ?? 0) >= 80, "the work of handling it is measured");
  assert.ok((slow.shown[0] ?? 0) >= 80, "so is the time until it is shown");
  console.log(JSON.stringify(slow));

  await page.getByLabel("Prompt").focus();
  await page.keyboard.insertText("日本語");
  assert.equal((await told(6))[5]?.what, "type", "words put in with no key are typing too");
  await page.locator(".told").dispatchEvent("menu");
  assert.equal((await told(7))[6]?.what, "tab.prev", "an action no event told of is measured");

  await page.getByText("A tab").evaluate((tab: HTMLElement) => {
    tab.click();
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    hidden = false;
  });
  await page.waitForTimeout(300);
  await page.locator(".told").dispatchEvent("menu");
  const last = await told(8);
  assert.equal(last.length, 8, "what a hidden window drew late is not kept");
  assert.equal(last[7]?.what, "tab.prev");

  // A second thing done while the first still waits for its frame.
  await page.evaluate(async () => {
    const frames: FrameRequestCallback[] = [];
    const request = window.requestAnimationFrame;
    window.requestAnimationFrame = (drawn) => frames.push(drawn);
    const click = (text: string) =>
      [...document.querySelectorAll("button")].find((one) => one.textContent === text)?.click();
    const rest = () => new Promise((rested) => setTimeout(rested, 20));
    click("A tab");
    await rest();
    click("Work for 80 ms");
    await rest();
    window.requestAnimationFrame = request;
    for (const drawn of frames) drawn(performance.now());
  });
  const both = (await told(9))[8];
  assert.equal(both?.what, "tab.show", "a frame is of the first thing it shows");
  assert.ok((both.work?.[0] ?? 0) >= 80, "with the work of all it shows");
  await page.locator(".told").dispatchEvent("menu");
  assert.equal((await told(10))[9]?.what, "tab.prev", "what follows it is measured by itself");

  await page.locator(".told").evaluate((told) => {
    told.dispatchEvent(new Event("menu"));
    told.dispatchEvent(new Event("next"));
  });
  assert.equal(
    (await told(11))[10]?.what,
    "tab.prev",
    "the first of two actions names their frame",
  );

  await page.getByLabel("A terminal").focus();
  await page.keyboard.insertText("æ¥æ¬èª");
  await page.waitForTimeout(300);
  await page.locator(".told").dispatchEvent("menu");
  assert.equal((await told(12))[11]?.what, "tab.prev", "words for a terminal are not typing");
} finally {
  await browser.close();
}
