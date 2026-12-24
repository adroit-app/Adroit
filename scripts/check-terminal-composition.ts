// Leaves a terminal in the middle of an input method's composition, without a server.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const story = `${pathToFileURL(resolve("dist/storybook/iframe.html"))}?id=terminal--live-input&viewMode=story`;
  const ime = await page.context().newCDPSession(page);
  const preedit = page.locator(".term-preedit");
  const input = page.locator(".term-input");
  const frames = page.locator(".live-frames li");
  const sent = async () =>
    (await frames.allTextContents()).map((frame) => Buffer.from(frame, "base64").toString("utf8"));
  const compose = (text: string) =>
    ime.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  const open = async () => {
    await page.goto(story);
    await page.waitForSelector('[data-live-ready="true"]');
    await input.focus();
    await compose("く");
    await preedit.waitFor({ state: "visible" });
    assert.equal(await preedit.textContent(), "く");
  };
  const usable = async (how: string) => {
    await preedit.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
    assert.equal(await preedit.isVisible(), false, `nothing half-written stays after ${how}`);
    await input.focus();
    assert.equal(await input.inputValue(), "", `nothing half-written is kept after ${how}`);
    const before = await frames.count();
    await page.keyboard.press("x");
    await page.waitForFunction(
      (count) => document.querySelectorAll(".live-frames li").length > count,
      before,
      { timeout: 2000 },
    );
    await compose("か");
    assert.equal(await preedit.textContent(), "か", `a new composition starts afresh after ${how}`);
    await ime.send("Input.insertText", { text: "か" });
    await preedit.waitFor({ state: "hidden" });
    // A worker encodes what is typed, so it is sent some time after it left the screen.
    const committed = async () => (await sent()).filter((frame) => frame.includes("か")).length;
    const until = Date.now() + 2000;
    while ((await committed()) === 0 && Date.now() < until) await page.waitForTimeout(20);
    await page.waitForTimeout(50);
    assert.equal(await committed(), 1, `the new composition is sent once after ${how}`);
  };

  // A tab left is parked out of sight, moved whole where the browser can and inserted anew where not.
  for (const move of ["moveBefore", "insertBefore"] as const) {
    await open();
    await page.evaluate(async (how) => {
      const view = document.querySelector(".term-view") as HTMLElement;
      const home = view.parentElement as HTMLElement;
      const parking = document.createElement("div");
      parking.hidden = true;
      home.after(parking);
      const frame = () => new Promise(requestAnimationFrame);
      parking[how](view, null);
      for (let drawn = 0; drawn < 5; drawn++) await frame();
      home[how](view, null);
      for (let drawn = 0; drawn < 5; drawn++) await frame();
    }, move);
    await usable(`its tab was left (${move})`);
  }

  // A web view can end a composition with its focus and tell the page nothing.
  await open();
  await page.evaluate(() => {
    const field = document.querySelector(".term-input") as HTMLTextAreaElement;
    document.addEventListener("compositionend", (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    });
    field.blur();
  });
  await usable("focus left it untold");
  console.log("Terminal composition checks passed");
} finally {
  await browser.close();
}
