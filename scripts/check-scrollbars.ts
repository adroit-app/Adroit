// Checks that what scrolls in the page shows its scrollbar only while the
// reader scrolls it, and that every one of them is as wide.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({
  args: ["--allow-file-access-from-files"],
  // Playwright leaves scrollbars out of what it draws otherwise.
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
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
      width: box.offsetWidth - box.clientWidth,
    }));
  // What is drawn where the box has its bar: the computed styles can say it is
  // out of sight while the engine draws it.
  const drawn = async () =>
    (await page.screenshot({ clip: { x: 190, y: 0, width: 10, height: 200 } })).toString("base64");
  const rest = await drawn();
  assert.equal((await of("#one")).shown, false);
  for (const selector of ["#one", "#two", ".sidebar-trees"])
    assert.equal((await of(selector)).width, 8, `the scrollbar of ${selector}`);

  await page.locator("#one").evaluate((box) => box.scrollTo(0, 100));
  await page.waitForTimeout(100);
  assert.equal((await of("#one")).shown, false, "what scrolls by itself must not show its bar");
  assert.equal(await drawn(), rest, "a bar at rest must not be drawn");

  await page.mouse.move(100, 100);
  assert.equal((await of("#one")).shown, false, "a pointer resting over it must not show its bar");
  await page.mouse.wheel(0, 200);
  await page.waitForSelector("#one[data-scrolling]");
  assert.notEqual(await drawn(), rest, "a bar must be drawn while its box is scrolled");
  assert.equal((await of("#two")).shown, false);
  await page.waitForSelector("#one:not([data-scrolling])", { timeout: 3000 });
  assert.equal(await drawn(), rest, "a bar must go once its box rests");
  console.log("Scrollbar checks passed");
} finally {
  await browser.close();
}
