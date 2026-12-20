import { mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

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

export default scenario("one-window-lists-and-drives-every-paired-machine", {
  tags: ["machines", "browser", "daemon"],
  timeout: 180000,
})
  .resource("daemon", () => DaemonCase.open("daemon-machines"), { timeout: 90000 })
  .step(
    "Pair a second machine from the window, drive its terminal, keep it across a reload, and keep the first usable once it goes away",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const other = join(await mkdtemp(join(tmpdir(), "adroit-second-machine-")), "state");
      const port = await freePort();
      const second = d.start([
        "serve",
        "--state",
        other,
        "--settings",
        d.settings,
        "--no-listen",
        "--listen-web",
        `127.0.0.1:${port}`,
      ]);
      await d.until(async () => (await stat(join(other, "link.sock")).catch(() => null)) !== null);
      const seed = (
        await d.run(["terminal", "start", "--state", other, "--cwd", d.worktree, "--", "/bin/sh"])
      ).stdout.trim();
      expect(seed).toMatch(/^[a-f0-9]{32}$/);

      await b.page.getByRole("button", { name: "Add machine…" }).click();
      await b.page.locator(".view-dialog input").fill(`http://localhost:${port}`);
      await b.page.getByRole("button", { name: "Pair", exact: true }).click();
      const pair = d.start(["pair", "--state", other]);
      const code = (await b.page.locator(".view-dialog .code").textContent())?.trim() ?? "";
      expect(code).toMatch(/^\d{3}-\d{3}$/);
      await d.until(async () =>
        String((pair as typeof pair & { output?: string }).output).includes("asks to pair"),
      );
      pair.stdin.end(`${code}\n`);
      await d.until(async () => pair.exitCode !== null);
      expect(pair.exitCode).toBe(0);

      await b.page.locator(".sidebar .list-row.environment").nth(1).waitFor({ timeout: 15000 });
      const row = b.page.locator(`.sidebar [data-key="terminal:${seed}"]`);
      await row.waitFor({ timeout: 15000 });
      await row.click();
      await b.page.waitForURL(new RegExp(`#/on/[0-9a-f]{64}/terminal/${seed}$`));
      await b.page.locator(".content-pane .term-screen").first().waitFor({ timeout: 15000 });
      b.evidence.second = { hash: new URL(b.page.url()).hash, seed };
      await d.capture("daemon-machines-second-terminal");

      await b.page.reload();
      await b.page.locator(".sidebar .list-row.environment").nth(1).waitFor({ timeout: 15000 });
      await row.waitFor({ timeout: 15000 });

      await b.page.goto(`${new URL("/", b.page.url()).href}#/settings/machines`);
      await b.page.getByRole("button", { name: "Rename…" }).click();
      await b.page.locator(".view-dialog input").fill("build box");
      await b.page.getByRole("button", { name: "Rename", exact: true }).click();
      await b.page
        .locator(".sidebar .list-row.environment", { hasText: "build box" })
        .waitFor({ timeout: 15000 });

      await b.page.locator(".sidebar-add", { hasText: "Add environment…" }).click();
      const asks = b.page.locator(".view-dialog");
      await asks.getByRole("radio", { name: "build box" }).check();
      await asks.getByLabel("New environment").fill("Work");
      await d.capture("daemon-machines-adding-an-environment");
      await asks.getByRole("button", { name: "Add", exact: true }).click();
      await b.page.waitForURL(/#\/on\/[0-9a-f]{64}@work\/new/);

      await b.page.goto(`${new URL("/", b.page.url()).href}#/settings/machines`);
      const shown = b.page.getByLabel("Show Work of build box in the tree");
      await shown.waitFor({ timeout: 15000 });
      expect(await shown.isChecked()).toBe(true);
      await d.capture("daemon-machines-settings");
      await shown.uncheck();
      const headings = b.page.locator(".sidebar .list-row.environment");
      await d.until(async () => (await headings.count()) === 2);

      await b.page.goto(`${new URL("/", b.page.url()).href}#/settings/connections`);
      await b.page.getByText("(this device)").waitFor({ timeout: 15000 });
      // Commands on the machine itself link to its server, and are no paired device.
      expect(await b.page.getByRole("button", { name: "Forget" }).count()).toBe(1);
      await d.capture("daemon-machines-paired-devices");

      await d.run(["terminal", "stop", "--state", other, seed]);
      second.kill("SIGTERM");
      await b.page
        .locator(".sidebar .list-row.environment", { hasText: "build box" })
        .locator(".standing-dot.off")
        .waitFor({ timeout: 15000 });
      await b.page.locator(`.sidebar [data-key="terminal:${d.seed}"]`).click();
      await b.page.waitForURL(new RegExp(`#/terminal/${d.seed}$`));
      await b.page.locator(".content-pane .term-screen").first().waitFor({ timeout: 15000 });
      await d.capture("daemon-machines-second-gone");

      // The browser reports each refused link to the machine that went away.
      expect(b.errors.filter((error) => !error.includes("WebSocket"))).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
    },
    { timeout: 120000 },
  )
  .build();
