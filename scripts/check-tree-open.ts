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
  await row(b).click({ modifiers: ["Shift"] });
  await shows(`${a} *${b}`, "a click with Shift opens a tab");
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
  console.log("Opening from the tree checks passed");
} finally {
  await browser.close();
}
