// Exercises browser persistence and a deliberately stalled session stream, without a server.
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
  await page.goto(`${base}?id=conversation-cache--storage&viewMode=story&globals=theme:light`);
  await page.waitForSelector('.cache-test-result[data-passed="true"]');
  await page.goto(
    `${base}?id=conversation-cache--delayed-reconnect&viewMode=story&globals=theme:light`,
  );
  await page.getByText("Saved history before the network replies.", { exact: true }).waitFor();
  assert.equal(await page.locator(".cached-conversation").isVisible(), true);
  assert.equal(
    await page.locator(".cached-conversation textarea").isVisible(),
    false,
    "the saved preview must not accept prompts or answers",
  );
  await page.screenshot({ path: "dist/shots/cached-conversation-connecting.png" });
  await page.evaluate(() => dispatchEvent(new Event("fixture-reconnect")));
  await page.waitForSelector('[data-cache-live="true"]');
  await page.getByText("Fresh authoritative conversation.", { exact: true }).waitFor();
  assert.equal(await page.locator(".cached-conversation").count(), 0);
  assert.equal(
    await page.getByText("Saved history before the network replies.", { exact: true }).count(),
    0,
    "a shorter fresh log must replace the saved tail, never append or duplicate it",
  );
  await page.goto(
    `${base}?id=conversation-cache--delayed-reconnect&viewMode=story&globals=theme:light`,
  );
  await page.getByText("Saved history before the network replies.", { exact: true }).waitFor();
  await page.evaluate(() => dispatchEvent(new Event("fixture-reconnect-fail")));
  await page.getByText("Saved conversation · Could not reconnect", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("Saved history before the network replies.", { exact: true }).isVisible(),
    true,
  );
  console.log(
    "Saved conversation persistence, early preview and authoritative replay checks passed",
  );
} finally {
  await browser.close();
}
