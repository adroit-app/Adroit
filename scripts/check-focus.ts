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
  // The keys come to what the conversation says, which takes them, from any
  // side: from the tree, from the details, and from writing.
  const reading = () =>
    page.evaluate(() => {
      const chat = document.querySelector("adroit-chat");
      return chat?.shadowRoot?.activeElement?.classList.contains("parts") ?? false;
    });
  for (const [from, keys] of [
    ["Fixture tree", ["Control+q", "l"]],
    ["Fixture details", ["Control+q", "h"]],
  ] as const) {
    await page.getByLabel(from).focus();
    for (const key of keys) await page.keyboard.press(key);
    await mode("CHAT");
    assert.equal(await reading(), true, `the transcript must take the keys from: ${from}`);
  }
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

  const mac = await browser.newPage({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
  });
  await mac.goto(`${base}?id=focus-mode--focused-editor&viewMode=story&globals=theme:light`);
  await mac.waitForSelector('[data-mode-ready="true"]');
  await mac.getByLabel("Prompt, edited in Neovim").focus();
  const command = (key: string, shiftKey: boolean) =>
    mac.evaluate(
      ({ key, shiftKey }) => {
        let target = document.activeElement;
        while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
        const event = new KeyboardEvent("keydown", {
          key,
          shiftKey,
          metaKey: true,
          bubbles: true,
          composed: true,
          cancelable: true,
        });
        target?.dispatchEvent(event);
        return {
          left: !event.defaultPrevented,
          told: document.querySelector<HTMLElement>("[data-mode-ready]")?.dataset.told ?? "",
        };
      },
      { key, shiftKey },
    );
  for (const key of ["=", "-", "0"])
    assert.deepEqual(
      await command(key, false),
      { left: true, told: "" },
      `Cmd+${key} in the prompt must be left to the menu`,
    );
  assert.deepEqual(
    await command("+", true),
    { left: false, told: "zoom:1" },
    "Cmd++ in the prompt must zoom in",
  );
  assert.deepEqual(
    await command("=", true),
    { left: false, told: "zoom:1 zoom:1" },
    "Cmd++ must zoom in as WebKit tells it, by the key without Shift",
  );
  for (const [off, key] of [
    ["Mod++", "+"],
    ["Mod++", "="],
    ["Mod+=", "="],
  ] as const) {
    await mac.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent("fixture-key-off", { detail })),
      off,
    );
    assert.deepEqual(
      await command(key, true),
      { left: true, told: "zoom:1 zoom:1" },
      `${off} taken away must not zoom when told as ${key}`,
    );
  }
  await mac.close();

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

  await page.goto(`${base}?id=content--conversation-by-keys&viewMode=story&globals=theme:light`);
  await page.getByText("Paragraph 119").waitFor();
  await page.getByLabel("editor", { exact: true }).focus();
  await step("l");
  assert.equal(await reading(), true, "the transcript must take the keys from a view beside it");
  const scrolled = () =>
    page.evaluate(
      () => document.querySelector("adroit-chat")?.shadowRoot?.querySelector(".parts")?.scrollTop,
    );
  const end = (await scrolled()) ?? 0;
  assert.ok(end > 0);
  for (let i = 0; i < 5; i++) await page.keyboard.press("k");
  assert.ok(((await scrolled()) ?? 0) < end, "k must read back through the conversation");

  for (const theme of ["light", "dark"]) {
    await page.goto(`${base}?id=page--session-by-keys&viewMode=story&globals=theme:${theme}`);
    const files = page.locator('.panel-tab[title="Files"]');
    // The story presses keys of its own, the last of which goes to the filter.
    await page.waitForFunction(() => document.activeElement?.matches(".filter-field-input"));
    await page.locator('.sidebar [data-depth][data-key="session:s-wait"]').click();
    await page.keyboard.press("j");
    await page.screenshot({ path: `dist/shots/cursor-tree-${theme}.png` });
    /** How strongly the focused row's edge stands out from what is around the row. */
    const ringed = () =>
      page.evaluate(() => {
        const row = document.activeElement;
        if (!(row instanceof HTMLElement)) return 0;
        const panel = row.closest(".app-panel");
        const line = /rgba?\([^)]*\)/.exec(
          getComputedStyle(row).boxShadow.split("inset").at(-2) ?? "",
        )?.[0];
        if (!panel || !line) return 0;
        const luminance = (color: string) => {
          const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? [])
            .map((part) => Number(part) / 255)
            .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const [low = 0, high = 0] = [line, getComputedStyle(panel).backgroundColor]
          .map(luminance)
          .sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      });
    const treeRow = await ringed();
    assert.ok(treeRow >= 3, `the tree's row stands out at ${treeRow}:1 in ${theme}`);

    const tabNumber = (index: number) =>
      page
        .locator(".details-panel .panel-tab")
        .nth(index)
        .evaluate((tab) => getComputedStyle(tab, "::after").content);
    assert.equal(await tabNumber(1), "none", "the tabs name no keys while these go elsewhere");
    await page.keyboard.press("Control+q");
    await page.keyboard.press("b");
    assert.equal(await tabNumber(1), '"2"', "the tabs name their keys once these go there");
    const at = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        if (!active?.closest(".app-panel.details")) return "outside";
        return active.matches(".app-panel") ? "panel" : (active.textContent ?? "");
      });
    await page.keyboard.press("1");
    await page.locator('.details-scroll:not([hidden]) .detail-row[tabindex="0"]').first().waitFor();
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    const first = await at();
    assert.ok(!["outside", "panel"].includes(first), `entering the details is on ${first}`);
    await page.keyboard.press("j");
    const second = await at();
    assert.notEqual(second, first, "j moves to the next row");
    await page.keyboard.press("k");
    assert.equal(await at(), first, "k moves back");
    for (let step = 0; step < 30; step += 1) {
      if (await page.evaluate(() => document.activeElement?.matches(".detail-row"))) break;
      await page.keyboard.press("j");
    }
    const detailRow = await ringed();
    assert.ok(detailRow >= 3, `the details' row stands out at ${detailRow}:1 in ${theme}`);
    await page.screenshot({ path: `dist/shots/cursor-details-${theme}.png` });

    const shown = () => page.locator(".details-panel .panel-tab.active").getAttribute("title");
    const overview = await shown();
    await page.keyboard.press("l");
    assert.notEqual(await shown(), overview, "l shows the next tab");
    assert.notEqual(await at(), "outside", "the keys stay in the details");
    await page.keyboard.press("h");
    assert.equal(await shown(), overview, "h shows the tab before");
    await page.keyboard.press("h");
    assert.equal(await shown(), overview, "the first tab has none before it");
    const number = await files.evaluate(
      (tab) => [...(tab.parentElement?.children ?? [])].indexOf(tab) + 1,
    );
    await page.keyboard.press(String(number));
    await page.locator(".files [data-path]").first().waitFor();
    await page.keyboard.press("j");
    await mode("FILES");
    const fileRow = await ringed();
    assert.ok(fileRow >= 3, `a file's row stands out at ${fileRow}:1 in ${theme}`);
    await page.screenshot({ path: `dist/shots/cursor-files-${theme}.png` });
    await page.keyboard.press("1");
    assert.equal(await shown(), overview, "a number leaves the files for another tab");

    const changed = page.locator('.details-part[data-component="changed"]:visible');
    await changed.locator(".detail-row").first().focus();
    await page.keyboard.press("Enter");
    const opened = changed.locator(".detail-open pre.diff").first();
    await opened.waitFor();
    // Shorter than the story's diff, whatever that holds.
    await opened.evaluate((one) => {
      one.style.maxHeight = "60px";
      one.style.overflow = "auto";
    });
    await page.keyboard.press("j");
    assert.ok(
      (await opened.evaluate((one) => one.scrollTop)) > 0,
      "j reads what a row opened to before it leaves the row",
    );

    await page.setViewportSize({ width: 1280, height: 420 });
    await page.locator('.panel-tab[title="Changes"]').click();
    const changes = page.locator(".changes:visible");
    await changes.locator("button.row").first().focus();
    await page.keyboard.press("Enter");
    await changes.locator("pre.diff").first().waitFor();
    assert.notEqual(await at(), "outside", "a view drawn afresh keeps the keys");
    const scrolled = () => changes.evaluate((one) => [one.scrollTop, one.scrollHeight]);
    await page.locator(".changes:visible button").last().focus();
    const [before = 0, whole = 0] = await scrolled();
    const room = await changes.evaluate((one) => one.clientHeight);
    assert.ok(whole > room, "the diff is longer than its room");
    await page.keyboard.press("j");
    assert.ok(((await scrolled())[0] ?? 0) > before, "past the last row, j reads on in the diff");
    await page.setViewportSize({ width: 1280, height: 800 });

    // As the shell does while the tree is on a machine.
    await page.evaluate(() => {
      const own = document.querySelector<HTMLElement>(".details-own");
      const idle = document.querySelector<HTMLElement>(".details-idle");
      if (!own || !idle) throw new Error("no details");
      own.hidden = true;
      idle.hidden = false;
      idle.append(Object.assign(document.createElement("button"), { textContent: "A machine's" }));
    });
    await page.locator('.sidebar [data-depth][data-key="session:s-wait"]').focus();
    await page.keyboard.press("Control+q");
    await page.keyboard.press("b");
    assert.notEqual(await at(), "panel", "entering a machine's details is on a row of theirs");
  }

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
