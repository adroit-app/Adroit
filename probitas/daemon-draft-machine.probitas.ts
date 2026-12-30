import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const agent = fileURLToPath(new URL("./scratch-agent.pl", import.meta.url));

async function freePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = (listener.address() as { port: number }).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return port;
}

export default scenario("a-new-session-begins-in-scratch-and-can-be-taken-to-another-machine", {
  tags: ["machines", "scratch", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-draft-machine", {
        scratchDir: (folder) => join(folder, "first-scratch"),
        agent: {
          name: "first-agent",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", agent, join(folder, "first-events.jsonl")],
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Draft in scratch over a terminal in a project, take the draft to a second machine and start it there",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { page } = b;
      const folder = join(d.folder, "second");
      const other = join(folder, "state");
      const scratch = join(folder, "second-scratch");
      const settings = join(folder, "settings.toml");
      await mkdir(scratch, { recursive: true });
      await writeFile(
        settings,
        `keep_awake = false\nscratch_dir = ${JSON.stringify(scratch)}\n[[agents]]\nid = "second-agent"\nname = "second-agent"\nkind = "acp"\n` +
          `command = ${JSON.stringify(["perl", agent, join(folder, "events.jsonl")])}\n` +
          `[extensions."adroit.resources"]\nenabled = false\n`,
      );
      const port = await freePort();
      const second = d.start([
        "serve",
        "--state",
        other,
        "--settings",
        settings,
        "--no-listen",
        "--listen-web",
        `127.0.0.1:${port}`,
      ]);
      await d.until(async () => (await stat(join(other, "link.sock")).catch(() => null)) !== null);
      await page.getByRole("button", { name: "Add machine…" }).click();
      await page.locator(".view-dialog input").fill(`http://localhost:${port}`);
      await page.getByRole("button", { name: "Pair", exact: true }).click();
      const pair = d.start(["pair", "--state", other]);
      const code = (await page.locator(".view-dialog .code").textContent())?.trim() ?? "";
      await d.until(async () =>
        String((pair as typeof pair & { output?: string }).output).includes("asks to pair"),
      );
      pair.stdin.end(`${code}\n`);
      await page.locator(".sidebar .list-row.environment").nth(1).waitFor({ timeout: 15000 });

      const field = (name: string) =>
        page.locator(`.content-pane:visible .launch-form [aria-label="${name}"]`);
      const where = field("Starts in");
      const machine = field("Machine");
      const prompt = page.locator(".content-pane:visible adroit-chat textarea");
      const seed = page.locator(`.sidebar [data-key="terminal:${d.seed}"]`);

      await seed.click();
      await page.locator(".content-pane .term-screen").first().waitFor({ timeout: 15000 });
      await page.keyboard.press("Control+Shift+n");
      await where.waitFor();
      expect(new URL(page.url()).hash).toBe("#/new");
      expect(await where.inputValue()).toBe("");

      await prompt.fill("Work on the other machine");
      await where.fill(d.worktree);
      await where.press("Enter");
      await d.capture("daemon-draft-machine-first");
      await machine.focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForURL(/#\/on\/[0-9a-f]{64}\/new$/);
      await d.until(async () => (await where.inputValue()) === "");
      const agents = await field("Agent setup").locator("option").allTextContents();
      expect(agents).toContain("second-agent");
      expect(agents).not.toContain("first-agent");
      expect(await prompt.inputValue()).toBe("Work on the other machine");
      await d.capture("daemon-draft-machine-second");

      await field("Agent setup").selectOption({ label: "second-agent" });
      await prompt.focus();
      await page.keyboard.press("Control+Enter");
      await page.waitForURL(/#\/on\/[0-9a-f]{64}\/session\/[0-9a-f]{32}$/, { timeout: 20000 });
      const started = (await readdir(join(other, "sessions"))).filter((one) =>
        /^[0-9a-f]{32}\.json$/.test(one),
      );
      expect(started).toHaveLength(1);
      const record = JSON.parse(await readFile(join(other, "sessions", started[0] ?? ""), "utf8"));
      expect(record.cwd).toBe(scratch);
      await d.until(async () =>
        (await readFile(join(folder, "events.jsonl"), "utf8").catch(() => "")).includes(
          "Work on the other machine",
        ),
      );

      // On the page's own machine again, a draft written for a folder is left as it is.
      await seed.click();
      await page.keyboard.press("Control+q");
      await page.keyboard.press("g");
      await page.keyboard.press("n");
      await page.waitForURL(/\/#\/new$/);
      await where.waitFor();
      await prompt.fill("Written for a project");
      await where.fill(d.worktree);
      await where.press("Enter");
      await prompt.focus();
      await page.keyboard.press("Control+Shift+n");
      await page.waitForURL(/\/#\/new\?draft=/);
      await d.until(async () => (await where.inputValue()) === "");
      expect(await prompt.inputValue()).toBe("");
      await page.getByRole("tab", { name: "New session" }).first().click();
      expect(await where.inputValue()).toBe(d.worktree);
      expect(await prompt.inputValue()).toBe("Written for a project");

      // The tree's menu goes on starting in the row's folder.
      await seed.click({ button: "right" });
      await page.getByRole("menuitem", { name: "New session here" }).click();
      await page.waitForURL(new RegExp(`#/new/${encodeURIComponent(d.worktree)}$`));
      expect(await where.inputValue()).toBe(d.worktree);

      second.kill("SIGTERM");
      const gone = machine.locator("option", { hasText: "(unavailable)" });
      await d.until(async () => (await gone.count()) === 1);
      expect(await gone.isDisabled()).toBe(true);
      await d.capture("daemon-draft-machine-gone");
      expect(b.errors.filter((error) => !error.includes("WebSocket"))).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
    },
    { timeout: 120000 },
  )
  .build();
