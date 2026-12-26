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
  const taken = await page.locator("adroit-chat").evaluateHandle((chat) => {
    const seen = { count: 0 };
    new MutationObserver((changes) => {
      for (const { removedNodes } of changes)
        if ([...removedNodes].some((node) => node.contains(chat))) seen.count++;
    }).observe(document, { childList: true, subtree: true });
    return seen;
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
  assert.equal(
    await taken.evaluate((seen) => seen.count),
    0,
    "a tab shown before stays in the page, not laid out again when it is shown again",
  );
  const chat = page.locator("adroit-chat");
  await chat.evaluate((view: HTMLElementTagNameMap["adroit-chat"]) => view.focusInput());
  await page.locator('.content-tab[data-tab-id="t2"]').click();
  assert.equal(await chat.isVisible(), false, "a tab not shown is out of sight");
  assert.equal(
    await chat.evaluate((view) => view.matches("[inert] *")),
    true,
    "a tab not shown is inert before a dialog makes it so",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest("adroit-chat") !== null),
    false,
    "a tab not shown keeps no focus",
  );
  await chat.evaluate((view: HTMLElementTagNameMap["adroit-chat"]) => view.focusInput());
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest("adroit-chat") !== null),
    false,
    "a tab not shown takes no focus",
  );

  // A split taken into another tab as a whole takes along where its panes are scrolled to.
  await page.locator('.content-tab[data-tab-id="t1"]').click();
  await page.getByLabel("Split right", { exact: true }).click();
  const first = page.locator('[data-pane-id="p1"] adroit-chat .parts');
  await first.evaluate((parts) => {
    parts.scrollTop = 240;
    parts.dispatchEvent(new Event("scroll"));
  });
  await page.locator('.content-tab[data-tab-id="t2"]').click();
  await page.getByLabel("Merge previous tab", { exact: true }).click();
  await first.waitFor();
  await page.waitForTimeout(200);
  assert.equal(Math.round(await first.evaluate((parts) => parts.scrollTop)), 240);

  await page.goto(`${base}?id=screens--picker&viewMode=story&globals=theme:light`);
  const field = page.locator(".picker-input");
  const results = page.locator(".picker-results");
  await field.fill(">");
  await results.evaluate((list) => {
    list.scrollTop = 600;
  });
  assert.equal(await results.evaluate((list) => list.scrollTop), 600);
  await field.fill("> pane");
  assert.equal(
    await results.evaluate((list) => list.scrollTop),
    0,
    "the picker shows what other words find from the start",
  );
  console.log("Tab switches preserve transcript reading positions without moveBefore");
} finally {
  await browser.close();
}
