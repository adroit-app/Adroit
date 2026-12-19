// Follows a session's first prompt from its draft to the agent's answer, without a server.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  await mkdir("dist/shots", { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const story = `${pathToFileURL(resolve("dist/storybook/iframe.html"))}?id=first-prompt--starting&viewMode=story`;
  const prompt = page.getByText("Say hello to the first prompt", { exact: true });
  const tell = (event: string) => page.evaluate((name) => dispatchEvent(new Event(name)), event);
  const open = async () => {
    await page.goto(story);
    await prompt.waitFor();
    await page.screenshot({ path: "dist/shots/first-prompt-starting.png" });
    // Every frame drawn while the conversation takes the preview's place holds the prompt.
    const gaps = await page.evaluate(async () => {
      const shown = () =>
        [...document.querySelectorAll("adroit-chat")].some((chat) =>
          chat.shadowRoot?.textContent?.includes("Say hello to the first prompt"),
        );
      let missed = 0;
      dispatchEvent(new Event("fixture-open"));
      for (let frame = 0; frame < 30; frame++) {
        await new Promise(requestAnimationFrame);
        if (!shown()) missed += 1;
      }
      return missed;
    });
    assert.equal(gaps, 0, "the first prompt must not vanish while its conversation opens");
    await page.waitForSelector('[data-opened="true"]');
    assert.equal(await page.locator(".cached-conversation").count(), 0);
  };

  await open();
  assert.equal(await prompt.count(), 1);
  assert.equal(
    await page.getByText("Queued", { exact: false }).count(),
    0,
    "the prompt is what the agent works on, not queued behind it",
  );
  await page.screenshot({ path: "dist/shots/first-prompt-opened.png" });
  await tell("fixture-taken");
  await page.waitForTimeout(100);
  assert.equal(await prompt.count(), 1, "the agent's own report must not repeat the prompt");

  await open();
  await tell("fixture-refused");
  await page.getByText("Not taken in", { exact: false }).waitFor();
  assert.equal(await prompt.count(), 1);
  // Closed and opened again, the conversation still holds it, until it is taken back.
  await tell("fixture-open");
  await page.getByText("Not taken in", { exact: false }).waitFor();
  assert.equal(await prompt.count(), 1);
  await page.screenshot({ path: "dist/shots/first-prompt-refused.png" });
  await page.evaluate(() => {
    const { controller } = document.querySelector("adroit-chat") as unknown as {
      controller: { state: { pending: { id: string }[] }; dismiss(id: string): void };
    };
    controller.dismiss(controller.state.pending[0]?.id ?? "");
  });
  await tell("fixture-open");
  await page.waitForSelector('[data-forgotten="true"]');
  console.log("First prompt checks passed");
} finally {
  await browser.close();
}
