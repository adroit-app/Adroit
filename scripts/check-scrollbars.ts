// Checks that what scrolls in the page shows its scrollbar only while the
// reader scrolls it, and that every one of them is as wide.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=tree--workspaces&viewMode=story&globals=theme:light`);
  await page.waitForSelector(".sidebar [data-key]");
  await page.evaluate(() => {
    for (const name of ["one", "two"]) {
      const box = document.createElement("div");
      box.id = name;
      box.style.cssText = "position:fixed;top:0;z-index:9;width:200px;height:200px;overflow:auto";
      box.style.left = name === "one" ? "0" : "300px";
      const tall = document.createElement("div");
      tall.style.height = "2000px";
      box.append(tall);
      document.body.append(box);
    }
  });
  const of = (selector: string) =>
    page.locator(selector).evaluate((box: HTMLElement) => ({
      shown: box.hasAttribute("data-scrolling"),
      colour: getComputedStyle(box).scrollbarColor,
      width: getComputedStyle(box).scrollbarWidth,
    }));
  const rest = await of("#one");
  assert.equal(rest.shown, false);
  for (const selector of ["#one", "#two", ".sidebar"])
    assert.equal((await of(selector)).width, "thin", `the scrollbar of ${selector}`);

  await page.locator("#one").evaluate((box) => box.scrollTo(0, 100));
  await page.waitForTimeout(100);
  assert.equal((await of("#one")).shown, false, "what scrolls by itself must not show its bar");

  await page.mouse.move(100, 100);
  assert.equal((await of("#one")).shown, false, "a pointer resting over it must not show its bar");
  await page.mouse.wheel(0, 200);
  await page.waitForSelector("#one[data-scrolling]");
  assert.notEqual((await of("#one")).colour, rest.colour);
  assert.equal((await of("#two")).shown, false);
  await page.waitForSelector("#one:not([data-scrolling])", { timeout: 3000 });
  assert.equal((await of("#one")).colour, rest.colour);
  console.log("Scrollbar checks passed");
} finally {
  await browser.close();
}
