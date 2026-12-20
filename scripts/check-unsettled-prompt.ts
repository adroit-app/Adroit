// Switches away from a conversation while its prompt is on its way and back, without a server.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  await mkdir("dist/shots", { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const story = `${pathToFileURL(resolve("dist/storybook/iframe.html"))}?id=unsettled-prompt--switching&viewMode=story`;
  const words = "Sent just before switching";
  const prompt = page.getByText(words, { exact: true });
  const opened = page.locator('[data-opened="true"]');
  const tell = (event: string) => page.evaluate((name) => dispatchEvent(new Event(name)), event);
  const draft = () =>
    page.evaluate(
      () => (document.querySelector("adroit-chat") as unknown as { draft: string }).draft,
    );
  const open = async () => {
    await page.goto(story);
    await opened.waitFor({ state: "attached" });
  };
  const send = () =>
    page.evaluate((text) => {
      const { controller } = document.querySelector("adroit-chat") as unknown as {
        controller: { send(prompt: string): void };
      };
      controller.send(text);
    }, words);
  const switchAndReturn = async () => {
    await tell("fixture-switch");
    await page.getByText("Another session", { exact: true }).waitFor();
    assert.equal(await prompt.count(), 0);
    await tell("fixture-return");
    await opened.waitFor({ state: "attached" });
  };

  await open();
  await send();
  await prompt.waitFor();
  for (let times = 0; times < 2; times++) {
    await switchAndReturn();
    await prompt.waitFor({ timeout: 2000 });
    assert.equal(await prompt.count(), 1, "a prompt the agent has yet to take in is shown as sent");
    assert.equal(await draft(), "", "and is not given back to be sent twice");
  }
  await page.screenshot({ path: "dist/shots/unsettled-prompt.png" });
  await tell("fixture-take");
  await page.waitForTimeout(100);
  assert.equal(await prompt.count(), 1, "the agent's own report must not repeat the prompt");
  await switchAndReturn();
  await prompt.waitFor({ timeout: 2000 });
  assert.equal(await prompt.count(), 1, "once taken in, the prompt is the conversation's");

  await open();
  await tell("fixture-deaf");
  await send();
  await prompt.waitFor();
  await switchAndReturn();
  assert.equal(await draft(), words, "a prompt the host never took goes back to the composer");
  console.log("Unsettled prompt checks passed");
} finally {
  await browser.close();
}
