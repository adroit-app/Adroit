import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const agent = fileURLToPath(new URL("./picker-agent.pl", import.meta.url));
const picker = "dialog.command-picker";
const query = `${picker} input[aria-label="Go to anything by name"]`;
const chat = ".content-pane adroit-chat";
const terminal = ".content-pane .terminal-screen";
async function show(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const mac = await b.page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await b.page.keyboard.press(mac ? "Meta+p" : "Control+Shift+p");
  await b.page.locator(picker).waitFor();
  return b.page.locator(query);
}

export default scenario("daemon-command-picker", {
  tags: ["picker", "session", "terminal", "browser", "daemon"],
  timeout: 120000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-picker", {
        agent: { name: "picker-test", acpSdk: "5.6.1", command: () => ["perl", agent] },
      }),
    { timeout: 90000 },
  )
  .step(
    "Offer a waiting native conversation ahead of folders and search codes, titles and state",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate(
        (hash) => {
          location.hash = hash;
        },
        `#/new/${encodeURIComponent(d.worktree)}`,
      );
      await b.page
        .locator(".content-pane .console-empty-path")
        .filter({ hasText: d.worktree })
        .waitFor();
      await b.page
        .locator('.content-pane select[aria-label="Agent setup"]:visible')
        .selectOption("picker-test");
      await b.page.getByRole("button", { name: "Start the session", exact: true }).click();
      await b.page.locator(`${chat} textarea`).waitFor();
      await b.page.locator(".content-pane .state-glyph.idle").waitFor();
      const session = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      const code = (await b.page.locator(".content-pane .session-code").textContent()) ?? "";
      const title = "Picker Zenith 日本語";
      await b.page.locator(".content-pane .session-tab").dblclick();
      const name = b.page.locator(".content-pane").getByLabel("Session name", { exact: true });
      await name.fill(title);
      await name.press("Enter");
      await b.page.locator(`${chat} textarea`).fill("Hold a test permission request");
      await b.page.locator(chat).getByRole("button", { name: "Send", exact: true }).click();
      await b.page.locator(".content-pane .state-glyph.wait").waitFor();
      await b.page
        .locator(chat)
        .getByRole("button", { name: "Write a message instead", exact: true })
        .click();
      const draft = "Unsent picker 日本語";
      await b.page.locator(`${chat} textarea`).fill(draft);
      await b.page.locator(chat).evaluate((node) => {
        (window as typeof window & { __pickerChat?: Element }).__pickerChat = node;
      });
      const input = await show(d);
      const first = await b.page
        .locator(picker)
        .getByRole("option")
        .first()
        .getAttribute("data-key");
      expect(first).toBe(`session:${session}`);
      await input.fill("@waiting");
      const waiting = await b.page
        .locator(picker)
        .getByRole("option")
        .evaluateAll((nodes) =>
          nodes.map((node) => ({ key: (node as HTMLElement).dataset.key, text: node.textContent })),
        );
      expect(waiting).toHaveLength(1);
      expect(waiting[0].key).toBe(`session:${session}`);
      await input.fill(`@running ${code}`);
      expect(await b.page.locator(picker).getByRole("option").count()).toBe(1);
      await input.fill("zenith pick");
      const matched = b.page.locator(picker).getByRole("option").filter({ hasText: title });
      await matched.waitFor();
      expect(await matched.getAttribute("data-key")).toBe(`session:${session}`);
      b.evidence.search = {
        session,
        code,
        title,
        first,
        waiting,
        words: await matched.textContent(),
      };
      await d.capture("daemon-picker-search");
      await input.press("Enter");
      await b.page.locator(picker).waitFor({ state: "hidden" });
      expect(
        await b.page
          .locator(chat)
          .evaluate(
            (node) => (window as typeof window & { __pickerChat?: Element }).__pickerChat === node,
          ),
      ).toBe(true);
      expect(await b.page.locator(`${chat} textarea`).inputValue()).toBe(draft);
      await b.page.locator(`${chat} textarea`).focus();
      await show(d);
      await b.page.locator(query).press("Escape");
      const restored = await b.page
        .locator(`${chat} textarea`)
        .evaluate((node) =>
          node.getRootNode() instanceof ShadowRoot
            ? (node.getRootNode() as ShadowRoot).activeElement === node
            : document.activeElement === node,
        );
      expect(restored).toBe(true);
      expect(b.errors).toHaveLength(0);
      return { session, code, title, draft };
    },
  )
  .step(
    "Open a selected known folder as a new conversation, then reuse the existing mounted chat",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const input = await show(d);
      await input.fill("worktree");
      const folder = b.page
        .locator(picker)
        .locator(`[role="option"][data-key=${JSON.stringify(`folder:${d.worktree}`)}]`);
      await folder.waitFor();
      await folder.focus();
      await b.page.keyboard.press("Enter");
      await b.page.locator(picker).waitFor({ state: "hidden" });
      const where = b.page.locator('.content-pane input[aria-label="Starts in"]');
      await where.waitFor();
      const chosenCwd = await where.inputValue();
      expect(chosenCwd).toBe(d.worktree);
      await show(d);
      await b.page.locator(query).fill(previous.code);
      const option = b.page
        .locator(picker)
        .locator(`[role="option"][data-key=${JSON.stringify(`session:${previous.session}`)}]`);
      await option.waitFor();
      await option.focus();
      await b.page.keyboard.press("Enter");
      await b.page.locator(picker).waitFor({ state: "hidden" });
      expect(
        await b.page
          .locator(chat)
          .evaluate(
            (node) => (window as typeof window & { __pickerChat?: Element }).__pickerChat === node,
          ),
      ).toBe(true);
      expect(await b.page.locator(`${chat} textarea`).inputValue()).toBe(previous.draft);
      b.evidence.folder = { cwd: d.worktree, formValue: chosenCwd };
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Open a real shell at the selected cwd and open or cancel the picker from terminal input",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await show(d);
      await b.page.locator(query).fill(`@waiting ${previous.code}`);
      await b.page.locator(query).press("Control+s");
      await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
      await b.page.locator(`${terminal} .term-view[data-state="connected"]`).waitFor();
      const shell = await b.page.locator(terminal).getAttribute("data-terminal-id");
      const input = b.page.locator(`${terminal} textarea[aria-label="Terminal input"]`);
      await input.focus();
      await b.page.keyboard.type("printf '\\nPICKER_SHELL_CWD=%s\\n' \"$PWD\"");
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${terminal} [data-row]`)
        .filter({ hasText: `PICKER_SHELL_CWD=${d.worktree}` })
        .waitFor();
      await show(d);
      await b.page.locator(query).press("Escape");
      expect(await input.evaluate((node) => document.activeElement === node)).toBe(true);
      b.evidence.shell = {
        shell,
        cwd: d.worktree,
        rows: await b.page.locator(`${terminal} [data-row]`).allTextContents(),
      };
      await d.capture("daemon-picker-shell-cwd");
      expect(b.errors).toHaveLength(0);
      return { ...previous, shell };
    },
  )
  .step(
    "Open actual Neovim at the selected cwd, then clean every owned process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const nvim = (await execute("nvim", ["--version"])).stdout.split("\n")[0];
      expect(nvim).toContain("NVIM");
      b.evidence.neovim = { available: true, version: nvim, verified: false };
      const old = b.page.url();
      await show(d);
      await b.page.locator(query).fill(`@waiting ${previous.code}`);
      await b.page.locator(query).press("Control+e");
      await b.page.waitForURL(
        (url) => url.href !== old && /#\/terminal\/[a-f0-9]{32}$/.test(url.href),
      );
      await b.page.locator(`${terminal} .term-view[data-state="connected"]`).waitFor();
      await b.page.locator(`${terminal} textarea`).focus();
      await b.page.keyboard.press("Escape");
      await b.page.keyboard.type(":echo 'PICKER_NVIM_CWD=' . getcwd()");
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${terminal} [data-row]`)
        .filter({ hasText: `PICKER_NVIM_CWD=${d.worktree}` })
        .waitFor();
      b.evidence.neovim = {
        available: true,
        version: nvim,
        verified: true,
        rows: await b.page.locator(`${terminal} [data-row]`).allTextContents(),
      };
      await d.capture("daemon-picker-neovim-cwd");
      await b.page.keyboard.press("Escape");
      await b.page.keyboard.type(":qa!");
      await b.page.keyboard.press("Enter");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
