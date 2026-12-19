// Checks answering a confirmation from the keyboard alone, in a real browser.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await mkdir("dist/shots", { recursive: true });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  const asked = page.locator("dialog[open]");
  const session = page.locator('.sidebar [data-key="session:c8wd"]');
  const ask = async (theme = "light") => {
    await page.goto(`${base}?id=tree--stopped-twice&viewMode=story&globals=theme:${theme}`);
    await asked.waitFor();
  };

  for (const theme of ["light", "dark"]) {
    await ask(theme);
    assert.deepEqual(await asked.locator("button kbd").allTextContents(), ["f", "Esc"]);
    await page.screenshot({ path: `dist/shots/answer-keys-${theme}.png` });
  }
  await asked.getByRole("button", { name: "Cancel", exact: true }).waitFor();

  await page.keyboard.press("d");
  await page.keyboard.press("Control+f");
  assert.equal(await asked.count(), 1, "a key for neither answer leaves it open");

  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });
  assert.equal(await session.count(), 1, "Escape forgets nothing");

  await ask();
  await asked.locator(".view-body").click();
  await page.keyboard.press("f");
  await asked.waitFor({ state: "detached" });
  await session.waitFor({ state: "detached" });

  await page.goto(
    `${base}?id=files-create--mark-copy-paste-and-trash&viewMode=story&globals=theme:light`,
  );
  await page.waitForSelector('[data-file-create-checked="true"]');

  await page.goto(`${base}?id=page--settings-keys&viewMode=story&globals=theme:light`);
  const reset = page.getByRole("button", { name: "Reset all…" });
  const resetting = page.getByRole("alertdialog");
  for (const key of ["Escape", "r"]) {
    await reset.click();
    await resetting.waitFor();
    await page.keyboard.press(key);
    await resetting.waitFor({ state: "detached" });
  }

  console.log("Answering by key checks passed");
} finally {
  await browser.close();
}
