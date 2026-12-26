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
    await page.goto(`${base}?id=tree--ended-step-by-step&viewMode=story&globals=theme:${theme}`);
    await asked.waitFor();
  };

  for (const theme of ["light", "dark"]) {
    await ask(theme);
    assert.deepEqual(await asked.locator("button kbd").allTextContents(), ["d", "Esc"]);
    await page.screenshot({ path: `dist/shots/answer-keys-${theme}.png` });
  }
  await asked.getByRole("button", { name: "Cancel", exact: true }).waitFor();

  await page.keyboard.press("f");
  await page.keyboard.press("Control+d");
  assert.equal(await asked.count(), 1, "a key for neither answer leaves it open");

  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });
  assert.equal(await session.count(), 1, "Escape deletes nothing");

  await ask();
  await asked.locator(".view-body").click();
  await page.keyboard.press("d");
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

  await page.goto(`${base}?id=content--ended-by-keys&viewMode=story&globals=theme:light`);
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const held = mac ? ["Meta"] : ["Control", "Shift"];
  const stop = async (presses = 1) => {
    await page.keyboard.press("Control+q");
    await page.keyboard.down("Shift");
    for (let at = 0; at < presses; at++) await page.keyboard.down("C");
    await page.keyboard.up("C");
    await page.keyboard.up("Shift");
  };
  const ended = page.locator("output");
  for (const field of ["filter", "terminal"]) {
    await page.getByLabel(field).focus();
    await page.keyboard.press([...held, "Backspace"].join("+"));
    assert.equal(await asked.count(), 0, "deleting stops nothing");
  }
  await stop(3);
  await asked.waitFor();
  assert.equal(await ended.textContent(), "", "keys held down do not say yes");
  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });
  assert.equal(await ended.textContent(), "");
  await stop();
  await asked.waitFor();
  await stop();
  await asked.waitFor({ state: "detached" });
  assert.equal(await ended.textContent(), "ended", "the second press ends it");

  await page.goto(`${base}?id=content--ended-by-own-keys&viewMode=story&globals=theme:light`);
  for (const keys of [["Control+x"], ["Control+q", "e", "z"]]) {
    await ended.evaluate((one) => {
      one.textContent = "";
    });
    await page.getByLabel("terminal").focus();
    for (const key of keys) await page.keyboard.press(key);
    await asked.waitFor();
    for (const key of keys) {
      assert.equal(await ended.textContent(), "", "a key on the way to the last says nothing");
      await page.keyboard.press(key);
    }
    await asked.waitFor({ state: "detached" });
    assert.equal(await ended.textContent(), "ended", `${keys.join(" ")} pressed again ends it`);
  }

  await page.getByLabel("terminal").focus();
  await page.keyboard.press("Control+x");
  await asked.waitFor();
  await page.keyboard.press("Control+q");
  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });

  // The dialog's close event comes in a later task than its answer.
  await page.getByLabel("terminal").focus();
  await page.keyboard.press("Control+x");
  await asked.waitFor();
  const atOnce = await page.evaluate(async () => {
    const told = document.querySelector("output") as HTMLOutputElement;
    const press = () =>
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    press();
    for (let at = 0; at < 10; at++) await Promise.resolve();
    told.textContent = "";
    press();
    for (let at = 0; at < 10; at++) await Promise.resolve();
    return { told: told.textContent, asking: document.querySelectorAll("dialog[open]").length };
  });
  assert.deepEqual(atOnce, { told: "", asking: 1 }, "keys after an answer ask anew");
  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });

  await page.goto(`${base}?id=content--ended-together&viewMode=story&globals=theme:light`);
  await asked.waitFor();
  await stop();
  await page.getByRole("dialog", { name: "End the second" }).waitFor();
  assert.equal(await ended.textContent(), "first ", "the keys answer only the question read");
  await stop();
  await asked.waitFor({ state: "detached" });
  assert.equal(await ended.textContent(), "first second ");

  console.log("Answering by key checks passed");
} finally {
  await browser.close();
}
