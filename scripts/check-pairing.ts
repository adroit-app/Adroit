import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  const story = (id: string) =>
    page.goto(`${base}?id=pairing--${id}&viewMode=story&globals=theme:light`);
  await mkdir("dist/shots", { recursive: true });
  await story("closed");
  await page.getByText("Allow pairing in an already connected Adroit", { exact: false }).waitFor();
  assert.equal(await page.locator(".code").count(), 0);
  assert.equal(await page.getByText("123-456").count(), 0);
  await page.screenshot({ path: "dist/shots/pairing-closed.png" });
  await story("queued");
  await page.locator(".code").waitFor();
  assert.equal(await page.locator(".code").textContent(), "123-456");
  await story("connected-window");
  await page.locator(".pairing-notice:not([hidden])").waitFor();
  const calls = async () =>
    JSON.parse((await page.locator(".app").getAttribute("data-pair-calls")) ?? "{}");
  assert.deepEqual(await calls(), { open: 0, approve: 0 });
  await page.screenshot({ path: "dist/shots/pairing-notice.png" });
  await page.getByRole("button", { name: "Review pairing", exact: true }).click();
  await page.getByRole("button", { name: "Allow pairing", exact: true }).click();
  const code = page.getByRole("textbox", { name: "Code shown on iPhone" });
  await code.waitFor();
  await code.fill("123-456");
  assert.deepEqual(await calls(), { open: 1, approve: 0 });
  await page.screenshot({ path: "dist/shots/pairing-review.png" });
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await page.getByText("Paired iPhone.", { exact: false }).waitFor();
  assert.deepEqual(await calls(), { open: 1, approve: 1 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator(".pairing-notice[hidden]").waitFor({ state: "attached" });
  console.log(
    "Closed pairing hides codes; connected windows notify and explicitly approve devices",
  );
} finally {
  await browser.close();
}
