// Checks focus and editor notices against the published Neovim prompt input.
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
  await page.goto(`${base}?id=focus-mode--focused-editor&viewMode=story&globals=theme:light`);
  await page.waitForSelector('[data-mode-ready="true"]');
  const mode = async (expected: string) => {
    await page.waitForFunction(
      (expected) => document.querySelector(".mode-chip")?.textContent === expected,
      expected,
    );
    assert.equal(await page.locator(".mode-chip").textContent(), expected);
  };
  const draw = (mode: string) =>
    page.evaluate(
      (mode) => window.dispatchEvent(new CustomEvent("fixture-mode", { detail: mode })),
      mode,
    );
  await page.getByLabel("Prompt, edited in Neovim").focus();
  for (const name of ["normal", "insert", "visual"]) {
    await draw(name);
    await mode(name.toUpperCase());
    await page.screenshot({ path: `dist/shots/focus-${name}.png` });
  }
  await page.getByLabel("Fixture tree").focus();
  await mode("TREE");
  await draw("insert");
  await mode("TREE");
  await page.screenshot({ path: "dist/shots/focus-tree.png" });
  await page.getByLabel("Fixture details").focus();
  await mode("DETAILS");
  await page.screenshot({ path: "dist/shots/focus-details.png" });
  await page.getByLabel("Fixture conversation", { exact: true }).focus();
  await mode("CHAT");
  await page.screenshot({ path: "dist/shots/focus-chat.png" });
  await page.getByLabel("Prompt, edited in Neovim").focus();
  await mode("INSERT");
  await page.evaluate(() => {
    const channel = (
      window as unknown as {
        __STORYBOOK_ADDONS_CHANNEL__: { emit(name: string, value: unknown): void };
      }
    ).__STORYBOOK_ADDONS_CHANNEL__;
    channel.emit("setCurrentStory", { storyId: "page--session-by-keys", viewMode: "story" });
  });
  await page.waitForSelector('[data-mode-ready="true"]', { state: "detached" });
  await page.waitForSelector('.sidebar [data-key="session:s-wait"]');
  await page.evaluate(() => {
    const mac = /Mac/.test(navigator.userAgent);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        metaKey: mac,
        ctrlKey: !mac,
        shiftKey: !mac,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.equal(
    await page.locator(".app").evaluate((app) => app.classList.contains("no-sidebar")),
    true,
    "a previous story must not consume the current story's keys",
  );

  await page.goto(`${base}?id=tree--workspaces&viewMode=story&globals=theme:light`);
  const leftToBrowser = (key: string) =>
    page.evaluate(
      (key) =>
        new Promise<boolean>((done) => {
          const heard = (event: KeyboardEvent) => {
            if (event.key !== key) return;
            removeEventListener("keydown", heard);
            done(!event.defaultPrevented);
          };
          addEventListener("keydown", heard);
          (window as unknown as { heardKey?: boolean }).heardKey = true;
        }),
      key,
    );
  const pressed = async (key: string) => {
    await page.evaluate(() => {
      delete (window as unknown as { heardKey?: boolean }).heardKey;
    });
    const left = leftToBrowser(key.split("+").at(-1) ?? key);
    await page.waitForFunction(
      () => (window as unknown as { heardKey?: boolean }).heardKey === true,
    );
    await page.keyboard.press(key);
    return left;
  };
  await page.locator('.sidebar [data-key="session:c8wd"]').focus();
  for (const key of ["Backspace", "Shift+Backspace"])
    assert.equal(await pressed(key), false, `${key} on a row must not go through the history`);
  const filter = page.locator(".filter-field-input");
  await page.keyboard.press("/");
  await page.keyboard.type("map");
  assert.equal(await pressed("Backspace"), true, "Backspace must stay the text's own");
  assert.equal(await filter.inputValue(), "ma");

  await page.goto(`${base}?id=content--panes-by-keys&viewMode=story&globals=theme:light`);
  await page.getByLabel("prompt", { exact: true }).waitFor();
  const step = async (key: string) => {
    await page.keyboard.press("Control+q");
    await page.keyboard.press(key);
  };
  /** The pane lit as the one with the keys, and the part of the window that has the focus. */
  const standing = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      const pane = active?.closest<HTMLElement>(".content-pane")?.dataset.paneId;
      return {
        lit: document.querySelector<HTMLElement>(".content-pane.focused")?.dataset.paneId,
        focus:
          pane ??
          (active?.closest(".sidebar")
            ? "tree"
            : active?.closest(".center-panel")
              ? "center"
              : active?.closest(".details-panel")
                ? "details"
                : "none"),
      };
    });
  const walk = async (from: string, ...steps: [key: string, lit: string, focus: string][]) => {
    for (const [at, [key, lit, focus]] of steps.entries()) {
      await step(key);
      assert.deepEqual(await standing(), { lit, focus }, `from ${from}, step ${at + 1}, ${key}`);
    }
  };
  await page.getByLabel("editor", { exact: true }).focus();
  await walk(
    "the editor",
    ["l", "stopped", "stopped"],
    ["l", "prompt", "prompt"],
    ["h", "stopped", "stopped"],
    ["h", "editor", "editor"],
    ["h", "editor", "tree"],
  );
  await page.getByLabel("prompt", { exact: true }).focus();
  await page.getByLabel("Fixture tree").focus();
  await walk("the tree", ["l", "editor", "center"], ["l", "stopped", "stopped"]);
  await page.getByLabel("editor", { exact: true }).focus();
  await page.getByLabel("Fixture details").focus();
  await walk("the details", ["h", "prompt", "center"], ["h", "stopped", "stopped"]);

  await page.goto(`${base}?id=terminal--live-input&viewMode=story&globals=theme:light`);
  await page.waitForSelector('[data-live-ready="true"]');
  const cursor = page.locator(".term-cursor");
  assert.equal(await cursor.isVisible(), true, "the terminal typed in shows its cursor");
  await page.locator(".live-clear").focus();
  assert.equal(await cursor.isVisible(), false, "a terminal without the focus shows no cursor");

  const terminal = page.locator(".terminal-screen");
  const prompt = page.getByLabel("Fixture prompt");
  const over = () => page.evaluate(() => dispatchEvent(new Event("fixture-terminal-over")));
  const openTerminal = async () => {
    await page.goto(`${base}?id=content--terminal-ending&viewMode=story&globals=theme:light`);
    await terminal.locator(".term-view").waitFor();
  };
  await openTerminal();
  await terminal.locator("textarea").first().focus();
  await over();
  assert.equal(await terminal.count(), 0, "a terminal closes once its program ends");
  assert.equal(await page.getByRole("tab").count(), 1, "its tab goes with it");
  assert.equal(
    await prompt.evaluate((one) => one === document.activeElement),
    true,
    "the keys go on to the view shown in its place",
  );
  await openTerminal();
  await page.getByLabel("Fixture search").focus();
  await over();
  assert.equal(await terminal.count(), 0);
  assert.equal(
    await page.getByLabel("Fixture search").evaluate((one) => one === document.activeElement),
    true,
    "a terminal ending elsewhere leaves the focus where the user types",
  );
  console.log("Focused area and published Neovim mode checks passed");
} finally {
  await browser.close();
}
