import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  // Exercise insertBefore as WebKit does, even when Chromium supports state-preserving moves.
  await page.addInitScript(() => {
    Reflect.deleteProperty(Element.prototype, "moveBefore");
  });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=content--kept-chat&viewMode=story&globals=theme:light`);
  const scroller = page.locator("adroit-chat .parts");
  await scroller.waitFor();
  await page.waitForFunction(() => {
    const parts = document.querySelector("adroit-chat")?.shadowRoot?.querySelector(".parts");
    return parts && parts.scrollHeight > parts.clientHeight + 500;
  });
  for (const top of [120, 0]) {
    await scroller.evaluate((parts, top) => {
      parts.scrollTop = top;
      parts.dispatchEvent(new Event("scroll"));
    }, top);
    await page.locator('.content-tab[data-tab-id="t2"]').click();
    await page.locator('.content-tab[data-tab-id="t1"]').click();
    // A later renderer update used to recreate the follower and jump to the end.
    await page.locator("adroit-chat").evaluate(async (chat) => {
      const view = chat as HTMLElement & {
        requestUpdate(): void;
        updateComplete: Promise<unknown>;
      };
      view.requestUpdate();
      await view.updateComplete;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(Math.round(await scroller.evaluate((parts) => parts.scrollTop)), top);
  }
  console.log("Tab switches preserve transcript reading positions without moveBefore");
} finally {
  await browser.close();
}
