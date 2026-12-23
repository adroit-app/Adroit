// On a phone, no control may squeeze the words beside it until they cannot be read.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Locator, type Page } from "playwright";

const base = pathToFileURL(resolve("dist/storybook/iframe.html"));

async function boxOf(one: Locator) {
  const box = await one.boundingBox();
  assert.ok(box, `${one} must be drawn`);
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

async function atLeast(one: Locator, width: number) {
  const box = await boxOf(one);
  assert.ok(box.width >= width, `${one} must be ${width}px wide or more, not ${box.width}`);
}

const checks: Record<string, (page: Page) => Promise<void>> = {
  "page--narrow-stopped-session": async (page) => {
    const card = page.locator(".pane-stopped");
    await card.locator(".composer-pick").first().waitFor();
    const within = await boxOf(card);
    const words = await boxOf(card.locator(".pane-stopped-words"));
    assert.ok(words.width >= within.width * 0.8, `the words have only ${words.width}px`);
    for (const control of await card.getByRole("button").all()) {
      const box = await boxOf(control);
      assert.ok(
        box.x >= within.x &&
          box.right <= within.right &&
          box.y >= words.bottom &&
          box.bottom <= within.bottom,
        `${await control.textContent()} must stay inside the card, under its words`,
      );
    }
  },
  "page--issue-start": async (page) => {
    for (const field of await page.locator(".launch-form .launch-input:visible").all())
      await atLeast(field, 140);
  },
  "page--narrow-tree": async (page) => {
    await atLeast(page.locator(".sidebar .filter-field").first(), 180);
    const bar = await boxOf(page.locator(".sidebar-bar"));
    for (const button of await page.locator(".sidebar-bar button:visible").all())
      assert.ok((await boxOf(button)).right <= bar.right, `${button} must not be cut off`);
  },
  "page--named-session": async (page) => {
    await page.getByRole("button", { name: "Show or hide the details", exact: true }).tap();
    const tab = page.locator(".details .panel-tab.active");
    const within = await boxOf(tab);
    assert.ok(within.width >= 44, "the open tab must be wide enough to touch");
    const label = tab.locator(".panel-tab-label");
    const name = await boxOf(label);
    const cut = await label.evaluate((one) => one.scrollWidth > one.clientWidth);
    assert.ok(
      name.y >= within.bottom || (!cut && name.right <= within.right),
      "the open tab must say its whole name or none of it",
    );
  },
  "activity--filtered": async (page) => {
    for (const row of await page.locator(".detail-row:visible").all()) {
      await atLeast(row.locator(".detail-title"), 140);
      const mark = await boxOf(row.locator(".detail-mark"));
      const words = await boxOf(row.locator(".detail-words"));
      assert.ok(mark.right <= words.x, "a row's fold must not lie over its words");
    }
  },
  "conversation-lists--prompts": async (page) => {
    for (const title of await page.locator(".detail-title:visible").all())
      await atLeast(title, 180);
  },
  "text-editor--changed-on-disk": async (page) => {
    await atLeast(page.locator(".text-editor-clash > :first-child"), 240);
  },
  "page--settings-keys-by-area": async (page) => {
    for (const does of await page.locator(".binding-action:visible").all())
      await atLeast(does, 120);
  },
  "page--settings-keys-recording": async (page) => {
    // Measured at once: the recorder ends by itself, and takes its buttons away.
    const over = await page
      .locator(".settings-pane")
      .evaluate((pane) => pane.scrollWidth - pane.clientWidth);
    assert.ok(over <= 0, `the page sticks out by ${over}px`);
  },
  "screens--key-list": async (page) => {
    for (const label of await page.locator(".keys-help-label:visible").all())
      await atLeast(label, 140);
  },
  "page--settings-profiles-native": async (page) => {
    const pane = await boxOf(page.locator(".settings-pane"));
    const row = await boxOf(page.locator(".profiles-save-row"));
    assert.ok(
      Math.abs(row.bottom - pane.bottom) <= 1,
      `the save row must end where the page does, not ${pane.bottom - row.bottom}px above`,
    );
  },
};

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
const failures: string[] = [];
try {
  await mkdir("dist/shots/layout", { recursive: true });
  await Promise.all(
    Object.entries(checks).map(async ([story, check]) => {
      for (const width of [320, 390]) {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          isMobile: true,
          hasTouch: true,
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.goto(`${base}?id=${story}&viewMode=story&globals=theme:light`);
        await page.waitForFunction(() =>
          globalThis.__STORYBOOK_ADDONS_CHANNEL__?.last("storyFinished"),
        );
        await check(page).catch((error: Error) =>
          failures.push(`${story} at ${width}px: ${error.message}`),
        );
        await page.screenshot({ path: `dist/shots/layout/${story}-${width}.png` });
        await context.close();
      }
    }),
  );
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
console.log("Phone layout checks passed");
