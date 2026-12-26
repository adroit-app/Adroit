// Checks where the tree's rows open, by click, key and menu, in a real browser.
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
  const rows = page.locator(".list-rows:not(.sidebar-inbox) > a.session[data-key]");
  const row = (id: string) =>
    page.locator(`.list-rows:not(.sidebar-inbox) > [data-key="session:${id}"]`);
  const shows = async (expected: string, why: string) =>
    assert.equal(await page.locator(".layout-shown").textContent(), expected, why);
  const draft = page.locator("adroit-chat");
  const focused = () =>
    page.evaluate(() =>
      document.activeElement?.closest(".content-pane.focused")
        ? "opened"
        : document.activeElement?.closest("[data-key]")
          ? "row"
          : document.activeElement?.tagName,
    );
  const open = async () => {
    await page.goto(`${base}?id=tree-open--from-the-tree&viewMode=story&globals=theme:light`);
    await draft.waitFor();
    await rows.nth(2).waitFor();
  };
  await open();
  const [a, b, c] = (await rows.evaluateAll((all) =>
    all.map((one) => (one as HTMLElement).dataset.key?.slice("session:".length)),
  )) as [string, string, string];

  await row(a).click();
  await shows(`*${a}`, "a click replaces the draft left empty");
  assert.equal(await focused(), "opened", "a click moves the focus to what it opens");
  await row(b).click({ modifiers: ["Shift"] });
  await shows(`${a} *${b}`, "a click with Shift opens a tab");
  assert.equal(await focused(), "opened", "a click with Shift moves the focus to the tab");
  assert.equal(page.context().pages().length, 1, "the browser opens no window of its own");
  assert.equal(
    await page.evaluate(() => getSelection()?.toString()),
    "",
    "a click with Shift selects no text",
  );
  await row(c).click();
  await shows(`${a} *${c}`, "a click replaces the tab shown alone");
  await row(a).click();
  await shows(`*${a} ${c}`, "what is shown already is selected");
  await row(a).click();
  assert.equal(await focused(), "opened", "a click on what is shown moves the focus to it");

  await row(b).focus();
  await page.keyboard.press("Enter");
  await shows(`*${b} ${c}`, "Enter replaces the tab shown");
  await row(a).focus();
  await page.keyboard.press("Shift+Enter");
  await shows(`${b} *${a} ${c}`, "Shift+Enter opens a tab beside it");

  await open();
  await row(a).click();
  await row(b).click({ button: "right" });
  await page.getByText("Open in new tab", { exact: true }).click();
  await shows(`${a} *${b}`, "the row's menu opens a tab");

  await open();
  await draft.evaluate((chat: HTMLElementTagNameMap["adroit-chat"]) => {
    chat.draft = "not yet sent";
  });
  await row(a).click();
  await shows(`draft *${a}`, "a draft with an unsent prompt is kept");

  await open();
  await draft.evaluate(async (chat: HTMLElementTagNameMap["adroit-chat"]) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const image = await new Promise<Blob | null>((done) => canvas.toBlob(done));
    if (image) await chat.attach([image]);
    if (chat.attachments.length !== 1) throw new Error("the draft took no image");
  });
  await row(a).click();
  await shows(`draft *${a}`, "a draft with only an image attached is kept");

  await open();
  await row(a).click();
  await row(b).click({ modifiers: ["Shift"] });
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const start = (letter: string) =>
    page.keyboard.press(`${mac ? "Meta" : "Control+Shift"}+${letter}`);
  await page.locator(".content-pane.focused textarea").focus();
  await start("t");
  await shows(`${a} *terminal-1`, "the keys for a terminal replace what the focused pane shows");
  assert.equal(await focused(), "opened", "the keys for a terminal move the focus to it");
  await start("n");
  await shows(`${a} *session-2`, "the keys for a session replace what the focused pane shows");
  if (mac) {
    await page.keyboard.press("Meta+Shift+t");
    await shows(`${a} session-2 *terminal-3`, "with Shift a terminal opens in a tab");
    await page.keyboard.press("Meta+Shift+n");
  } else {
    for (const key of ["Control+q", "g", "Shift+T", "Control+q", "g", "Shift+N"])
      await page.keyboard.press(key);
  }
  await shows(`${a} session-2 terminal-3 *session-4`, "with Shift a session opens in a tab");

  await open();
  const startsIn = page.getByLabel("Starts in");
  await startsIn.fill("/elsewhere");
  await start("t");
  await shows("*terminal-1@/elsewhere", "a draft tells the folder typed in it since it opened");

  await page.goto(
    `${base}?id=tree-open--sessions-and-terminals&viewMode=story&globals=theme:light`,
  );
  await row("s-run").waitFor();
  const tree = page.locator(".list-rows:not(.sidebar-inbox) > [data-key]");
  assert.deepEqual(
    await tree.evaluateAll((all) =>
      all.map((one) => {
        const row = one as HTMLElement;
        return `${row.dataset.depth} ${row.dataset.key?.split("/").at(-1)}`;
      }),
    ),
    [
      "0 environment",
      "1 next-Adroit",
      "2 next-Adroit",
      "3 session:s-wait",
      "4 session-terminals:k7f3",
      "5 session-terminal:t-shell",
      "5 session-terminal:t-vim",
      "3 session:s-run",
      "4 session-terminals:m2pq",
      "5 session-terminal:t-dev",
      "3 session:s-web",
      "2 next-Adroit",
      "3 terminal:t-shell",
      "3 terminal:t-vim",
      "3 terminal:t-dev",
      "3 terminal:t-hand",
      "2 next-Adroit",
      "3 redesign",
      "1 adroit-chat",
      "2 adroit-chat",
      "3 session:s-chat",
    ],
  );
  assert.deepEqual(
    await page
      .locator('[data-key="session-terminals:m2pq"]')
      .evaluate((row) => [row.dataset.terminalCwd?.split("/").at(-1), row.dataset.conversation]),
    ["redesign", "m2pq"],
    "a terminal started beside a session's others is opened from that session",
  );
  await page.mouse.move(1000, 600);
  assert.equal(
    await page.locator('[data-kind="worktree"]').getByLabel("More").isVisible(),
    true,
    "a worktree's menu shows without pointing at it",
  );
  await page.screenshot({ path: "dist/shots/tree-terminals.png" });

  await page.goto(`${base}?id=tree--starting-width&viewMode=story&globals=theme:light`);
  const workspace = page.locator('[data-key="workspace:/Users/me/src/weather-map"]');
  await workspace.waitFor();
  const files = page.locator('[data-key="files:/Users/me/src/bookshop"]');
  const redraw = (part: string) =>
    page.evaluate(
      (label) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click(),
      part,
    );
  for (const expected of ["false", "true"]) {
    await workspace.hover();
    await page.mouse.down();
    await redraw(expected === "false" ? "Hide files" : "Show files");
    await page.mouse.up();
    assert.equal(
      await workspace.getAttribute("aria-expanded"),
      expected,
      "a press turns the row though the tree changes before it is let go",
    );
    // What changed during the press is drawn once it is over.
    await files.waitFor({ state: expected === "false" ? "detached" : "attached", timeout: 2000 });
  }
  await workspace.hover();
  await page.mouse.down();
  await redraw("Hide files");
  await page.mouse.move(1000, 600);
  await page.mouse.up();
  await files.waitFor({ state: "detached", timeout: 2000 });
  assert.equal(
    await workspace.getAttribute("aria-expanded"),
    "true",
    "a press let go elsewhere turns nothing",
  );

  await redraw("Show files");
  await files.waitFor({ state: "attached", timeout: 2000 });
  await workspace.hover();
  await page.mouse.down();
  await redraw("Hide files");
  assert.equal(await files.count(), 1, "nothing is drawn during a press");
  await page.evaluate(() => dispatchEvent(new Event("blur")));
  await files.waitFor({ state: "detached", timeout: 2000 });
  await page.mouse.move(1000, 600);
  await page.mouse.up();

  await page.goto(`${base}?id=tree-open--from-the-tree&viewMode=story&globals=theme:light`);
  await rows.nth(2).waitFor();
  const folder = page.locator('.list-rows:not(.sidebar-inbox) > [aria-expanded="true"]').first();
  await row(a).evaluate((one) => one.setAttribute("data-kept", ""));
  await row(b).click();
  assert.equal(
    await row(a).getAttribute("data-kept"),
    "",
    "a row nothing changed of is not drawn again when another is opened",
  );
  await folder.click();
  assert.equal(await focused(), "row", "a click that only folds a row keeps the focus on it");

  const tablet = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
  });
  await tablet.goto(`${base}?id=tree-open--from-the-tree&viewMode=story&globals=theme:light`);
  await tablet.locator(`.list-rows:not(.sidebar-inbox) > [data-key="session:${a}"]`).tap();
  assert.equal(await tablet.locator(".layout-shown").textContent(), `*${a}`);
  assert.notEqual(
    await tablet.evaluate(() => document.activeElement?.tagName),
    "TEXTAREA",
    "a touch opens no keyboard",
  );
  await tablet.close();

  await page.goto(`${base}?id=tree--starting-width&viewMode=story&globals=theme:light`);
  await workspace.waitFor();
  const filter = page.getByPlaceholder("Filter");
  const opened = (one: typeof workspace) => one.getAttribute("aria-expanded");
  await filter.fill("weather");
  await workspace.click();
  assert.equal(await opened(workspace), "false", "a click folds a row while filtering");
  await workspace.click();
  assert.equal(await opened(workspace), "true", "a click opens it again while filtering");
  await workspace.click();
  await filter.fill("weather-map");
  assert.equal(await opened(workspace), "true", "another filter shows everything it finds");
  await workspace.click();
  await filter.fill("");
  assert.equal(await opened(workspace), "true", "what is folded while filtering is so then alone");

  await redraw("Show files");
  const all = async (label: string) => {
    await page.getByLabel("More for every environment").click();
    await page.getByText(label, { exact: true }).click();
  };
  const closed = page.locator(
    '.list-rows:not(.sidebar-inbox) > [aria-expanded="false"]:not([data-kind="directory"], [data-key="archive"])',
  );
  const archive = page.locator('[data-key="archive"]');
  assert.notEqual(await closed.count(), 0);
  await all("Unfold all");
  assert.equal(await closed.count(), 0, "everything in the workspaces is unfolded with them");
  assert.equal(await opened(archive), "false", "the archive, outside the workspaces, stays folded");
  assert.notEqual(await page.locator('[data-kind="directory"]').count(), 0);
  await all("Fold all");
  assert.equal(await opened(workspace), "false", "every workspace folds");
  assert.equal(await page.locator('[data-kind="group"]').count(), 0);

  const at = () =>
    page.evaluate(() => {
      const row = document.activeElement?.closest<HTMLElement>("[data-key]");
      return row?.dataset.key ?? document.activeElement?.className;
    });
  const sequence = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const stop = () => sequence("Control+q", "Shift+C");
  const listed = async () => {
    await page.goto("about:blank");
    await page.goto(`${base}?id=tree--workspaces&viewMode=story&globals=theme:light`);
    await row("m2pq").waitFor();
  };

  await listed();
  await row("m2pq").focus();
  await stop();
  await page.locator("dialog[open]").waitFor();
  await page.evaluate(() => dispatchEvent(new Event("fixture-retitle")));
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  assert.equal(await at(), "session:m2pq", "a row drawn again while asked about keeps the keys");
  await stop();
  await page.evaluate(() => dispatchEvent(new Event("fixture-retitle")));
  await stop();
  await page.locator("dialog").waitFor({ state: "detached" });
  await row("m2pq").waitFor({ state: "detached" });
  const near = await at();
  assert.match(near ?? "", /bookshop/, "closed after asking, a session leaves the keys near it");

  await open();
  await folder.click();
  await page
    .locator('.list-rows:not(.sidebar-inbox) > [data-key="session:s-wait"]')
    .waitFor({ state: "detached" });
  const waits = page.locator(".sidebar-inbox [data-key]").first();
  await waits.focus();
  const asks = await at();
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.showModal();
    dispatchEvent(new Event("fixture-retitle"));
    dialog.close();
  });
  await page.waitForFunction(() => document.activeElement?.closest(".sidebar-inbox"));
  assert.equal(await at(), asks, "a row waiting on the user keeps the keys as a tree's does");

  await listed();
  await page.evaluate(() =>
    document.querySelector<HTMLElement>(".center-content")?.parentElement?.focus(),
  );
  await stop();
  await stop();
  await row("k7f3").waitFor({ state: "detached" });
  await sequence("Control+q", "h");
  assert.match(
    (await at()) ?? "",
    /m2pq|bookshop/,
    "the keys come back to the tree near the session shown, closed meanwhile",
  );

  await listed();
  await archive.click();
  await row("c8wd").focus();
  await stop();
  await stop();
  await page.locator('[data-session="c8wd"][data-stage="closed"]').waitFor();
  assert.equal(await at(), "session:h4xz", "the keys do not follow a session into the archive");

  await open();
  await row(b).click();
  await row(b).focus();
  await stop();
  await row(b).waitFor({ state: "detached" });
  assert.equal(await focused(), "row", "closing what is shown from the tree keeps the keys there");
  console.log("Opening from the tree checks passed");
} finally {
  await browser.close();
}
