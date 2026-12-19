// Checks that Monaco's languages are offered only while files open in it.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  // The size the desktop app opens its settings window at.
  const page = await browser.newPage({ viewport: { width: 1080, height: 760 } });
  await mkdir("dist/shots", { recursive: true });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  const editor = page.getByRole("combobox", { name: "Editor", exact: true });
  const languages = page.getByRole("combobox", { name: "Add a language" });
  const open = async () => {
    await page.goto(
      `${base}?id=page--settings-editor-of-the-app&viewMode=story&globals=theme:light`,
    );
    await editor.locator("option", { hasText: "Neovim" }).waitFor({ state: "attached" });
  };
  await open();
  assert.deepEqual(await editor.locator("option").allTextContents(), ["Monaco", "Neovim"]);
  assert.equal(await languages.isVisible(), true, "Monaco's languages are offered with it");
  await page.screenshot({ path: "dist/shots/settings-editor-monaco.png" });

  await editor.selectOption("Neovim");
  assert.equal(await languages.isVisible(), false, "they are not with another editor");
  await page.screenshot({ path: "dist/shots/settings-editor-neovim.png" });

  await open();
  assert.equal(await editor.inputValue(), "adroit.neovim");
  assert.equal(await languages.isVisible(), false, "nor once the editor was kept");

  await editor.selectOption("Monaco");
  assert.equal(await languages.isVisible(), true, "they come back with Monaco");
  console.log("Editor settings checks passed");
} finally {
  await browser.close();
}
