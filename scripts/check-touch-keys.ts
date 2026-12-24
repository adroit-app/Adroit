// Fails when any story names a key on a touch screen, which has none to press.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserContext, chromium, type Page } from "playwright";
import { storyViews } from "./stories.ts";

/** Where keys are what is read: the key list and the key settings. */
const ABOUT_KEYS = ".keys-help-keys, .keys-kbd";

/** Keys a mouse's screen names, each in a story that must go on drawing it for this to check anything. */
const NAMED = {
  "conversation-lists--prompt-taken-to-a-draft": ".console-legend-keys",
  "page--session-by-keys": ".sidebar-title-keys",
  "page--session-with-overview": ".kbd-list",
  "screens--picker": ".picker-help",
  "screens--phone-session-menu": ".context-menu",
};

const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
const open = async (page: Page, id: string) => {
  await page.goto(`${base}?id=${id}&viewMode=story&globals=theme:light`);
  await page.waitForFunction(() => {
    const channel = globalThis.__STORYBOOK_ADDONS_CHANNEL__;
    return channel?.last("storyFinished");
  });
  const menu = page.getByRole("button", { name: "Session menu", exact: true });
  if (await menu.isVisible()) await menu.click();
};

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const [id, where] of Object.entries(NAMED)) {
    await open(desk, id);
    await desk
      .locator(`${where} kbd`)
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => assert.fail(`${id} names a key with a mouse`));
  }

  const ids = storyViews([])
    .filter((view) => view.theme === "light")
    .map((view) => view.id);
  const views = [
    ...ids.map((id) => ({ id, width: 390, height: 844 })),
    ...Object.keys(NAMED).map((id) => ({ id, width: 844, height: 390 })),
  ].values();
  const named: string[] = [];
  const work = async (context: BrowserContext) => {
    const page = await context.newPage();
    for (const { id, width, height } of views) {
      await page.setViewportSize({ width, height });
      await open(page, id);
      await page.waitForTimeout(100);
      // A locator also looks into the shadow roots.
      for (const key of await page.locator("kbd").all()) {
        const about = await key.evaluate((node, about) => node.closest(about) !== null, ABOUT_KEYS);
        if (!about && (await key.isVisible()))
          named.push(`${id} at ${width}x${height}: ${await key.textContent()}`);
      }
    }
  };
  await Promise.all(
    Array.from({ length: 6 }, async () =>
      work(await browser.newContext({ isMobile: true, hasTouch: true })),
    ),
  );
  assert.deepEqual(named, [], "a touch screen names no key");
  console.log("Touch key checks passed");
} finally {
  await browser.close();
}
