import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "@probitas-test/probitas";
import { BrowserCase } from "./browser.ts";

const execute = promisify(execFile);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const artifacts = fileURLToPath(new URL("./artifacts/", import.meta.url));

export class DaemonCase {
  readonly evidence: Record<string, unknown> = {};
  readonly children: ChildProcessWithoutNullStreams[] = [];
  readonly marker = `ADROIT_TERMINAL_E2E_RUN=${crypto.randomUUID()}`;
  readonly binary =
    process.env.ADROIT_E2E_BINARY ??
    fileURLToPath(new URL("../target/debug/adroit-next", import.meta.url));
  readonly pageFolder =
    process.env.ADROIT_E2E_PAGE ?? fileURLToPath(new URL("../packages/web/dist/", import.meta.url));
  readonly env = {
    ...process.env,
    ADROIT_TERMINAL_E2E_RUN: this.marker.split("=")[1],
    SHELL: "/bin/sh",
    ENV: "",
    BASH_ENV: "",
  };
  browser?: BrowserCase;
  seed = "";
  #closed = false;
  constructor(
    readonly folder: string,
    readonly name = "daemon-shell",
  ) {}
  get state() {
    return join(this.folder, "state");
  }
  get worktree() {
    return join(this.folder, "worktree");
  }
  get settings() {
    return join(this.folder, "settings.toml");
  }

  async run(args: string[]) {
    return execute(this.binary, args, { env: this.env, timeout: 20000, maxBuffer: 1024 * 1024 });
  }
  async terminal(verb: string, rest: string[] = []) {
    return this.run(["terminal", verb, "--state", this.state, ...rest]);
  }
  async list(): Promise<string> {
    return (await this.terminal("list")).stdout;
  }

  static async open(
    name = "daemon-shell",
    options: {
      agent?: { name: string; command: (folder: string) => readonly string[]; acpSdk: string };
      prepare?: (test: DaemonCase) => Promise<void>;
      extensions?: Readonly<Record<string, boolean>>;
      manifests?: (folder: string) => Readonly<Record<string, string>>;
      scratchDir?: (folder: string) => string;
      picker?: (
        folder: string,
      ) => Promise<{ roots: string[]; ghq: boolean }> | { roots: string[]; ghq: boolean };
    } = {},
  ): Promise<DaemonCase> {
    expect(process.platform).toBe("linux");
    expect(process.env.ADROIT_BROWSER_TEST_VM).toBe("next-adroit-plan");
    const test = new DaemonCase(await mkdtemp(join(tmpdir(), "adroit-terminal-browser-")), name);
    try {
      await mkdir(test.worktree);
      await writeFile(
        join(test.worktree, "long-output.txt"),
        Array.from(
          { length: 10000 },
          (_, index) => `${String(index + 1).padStart(5, "0")} 日本語 café UTF8 terminal flow\n`,
        ).join(""),
      );
      await options.prepare?.(test);
      const settings = test.settings;
      const picker = await options.picker?.(test.folder);
      await writeFile(
        settings,
        "keep_awake = false\n" +
          (options.scratchDir
            ? `scratch_dir = ${JSON.stringify(options.scratchDir(test.folder))}\n`
            : "") +
          "[agents]\n" +
          (options.agent
            ? `[agents.${JSON.stringify(options.agent.name)}]\ncommand = ${JSON.stringify(options.agent.command(test.folder))}\nacp_sdk = ${JSON.stringify(options.agent.acpSdk)}\n`
            : "") +
          ["adroit.resources", "adroit.git", "adroit.jj", "adroit.github", "adroit.usage-limits"]
            .map(
              (name) =>
                `[extensions."${name}"]\nenabled = ${options.extensions?.[name] ?? false}\n`,
            )
            .join("") +
          Object.entries(options.manifests?.(test.folder) ?? {})
            .map(
              ([id, path]) =>
                `[extensions.${JSON.stringify(id)}]\nenabled = true\nmanifest = ${JSON.stringify(path)}\n`,
            )
            .join("") +
          (picker
            ? `\n[picker]\nroots = ${JSON.stringify(picker.roots)}\nghq = ${picker.ghq}\n`
            : ""),
      );
      const listener = createServer();
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const address = listener.address();
      expect(address).not.toBeNull();
      const port = (address as { port: number }).port;
      await new Promise<void>((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve())),
      );
      const server = test.start([
        "serve",
        "--state",
        test.state,
        "--settings",
        settings,
        "--no-listen",
        "--listen-web",
        `127.0.0.1:${port}`,
        "--page",
        test.pageFolder,
      ]);
      await test.until(async () => {
        try {
          return (await fetch(`http://127.0.0.1:${port}/`)).ok;
        } catch {
          return false;
        }
      });
      const pair = test.start(["pair", "--state", test.state]);
      test.browser = await BrowserCase.open(test.name, false, {
        target: `http://127.0.0.1:${port}/`,
        readySelector: ".pair-card .code",
      });
      const code =
        (await test.browser.page.locator(".pair-card .code").textContent())?.trim() ?? "";
      expect(code).toMatch(/^\d{3}-?\d{3}$/);
      await test.until(async () =>
        String((pair as typeof pair & { output?: string }).output).includes("asks to pair"),
      );
      pair.stdin.end(`${code}\n`);
      await test.until(async () => pair.exitCode !== null);
      expect(pair.exitCode).toBe(0);
      await test.browser.page.locator(".sidebar").waitFor();
      test.seed = (
        await test.terminal("start", ["--cwd", test.worktree, "--", "/bin/sh"])
      ).stdout.trim();
      expect(test.seed).toMatch(/^[a-f0-9]{32}$/);
      test.evidence.setup = {
        state: test.state,
        worktree: test.worktree,
        seed: test.seed,
        serverPid: server.pid,
        target: `http://127.0.0.1:${port}/`,
        identity:
          "Fresh browser-generated test identity, approved only on this disposable server by its displayed code",
      };
      return test;
    } catch (error) {
      await test[Symbol.asyncDispose]();
      return Promise.reject(error);
    }
  }

  start(args: string[]): ChildProcessWithoutNullStreams {
    const child = spawn(this.binary, args, { env: this.env, stdio: "pipe" });
    const recorded = child as typeof child & { output: string };
    recorded.output = "";
    child.on("error", (error) => {
      recorded.output += `\n${error.message}`;
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        recorded.output = (recorded.output + String(data)).slice(-1024 * 1024);
      });
    this.children.push(child);
    return child;
  }

  async until(check: () => Promise<boolean>, timeout = 20000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (!(await check()) && Date.now() < deadline) await pause(50);
    expect(await check()).toBe(true);
  }

  async capture(name: string): Promise<void> {
    await mkdir(artifacts, { recursive: true });
    await this.browser?.page.screenshot({ path: join(artifacts, `${name}.png`), fullPage: true });
  }

  async processExists(pid: number): Promise<boolean> {
    return readFile(`/proc/${pid}/stat`).then(
      () => true,
      () => false,
    );
  }

  async ownedProcesses(): Promise<Array<{ pid: number; command: string }>> {
    const found: Array<{ pid: number; command: string }> = [];
    for (const item of await readdir("/proc")) {
      if (!/^\d+$/.test(item)) continue;
      try {
        const environment = await readFile(`/proc/${item}/environ`, "utf8");
        if (environment.split("\0").includes(this.marker))
          found.push({
            pid: Number(item),
            command: (await readFile(`/proc/${item}/cmdline`, "utf8")).replaceAll("\0", " "),
          });
      } catch {
        /* Processes can exit between the directory and environment reads. */
      }
    }
    return found;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const failures: string[] = [];
    try {
      await this.browser?.[Symbol.asyncDispose]();
      try {
        const ids = (await this.list()).match(/^[a-f0-9]{32}/gm) ?? [];
        for (const id of ids)
          await this.terminal("stop", [id]).catch((error) => failures.push(String(error)));
        await this.until(async () => (await this.list()).trim() === "");
        this.evidence.terminalsAfterCleanup = (await this.list()).trim();
      } catch (error) {
        failures.push(String(error));
      }
      const owned = await this.ownedProcesses();
      this.evidence.ownedBeforeCleanup = owned;
      const serverPid = this.children[0]?.pid;
      for (const item of owned.filter((item) => item.pid !== serverPid)) {
        try {
          process.kill(item.pid, "SIGTERM");
        } catch {
          /* Already exited. */
        }
      }
      await pause(200);
      for (const item of (await this.ownedProcesses()).filter((item) => item.pid !== serverPid)) {
        try {
          process.kill(item.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
      await this.until(async () =>
        (
          await Promise.all(
            owned
              .filter((item) => item.pid !== serverPid)
              .map((item) => this.processExists(item.pid)),
          )
        ).every((alive) => !alive),
      );
      for (const child of this.children) {
        if (child.exitCode === null) child.kill("SIGTERM");
      }
      await pause(200);
      for (const item of await this.ownedProcesses()) {
        try {
          process.kill(item.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
      await this.until(async () => (await this.ownedProcesses()).length === 0);
      await this.until(async () =>
        (await Promise.all(owned.map((item) => this.processExists(item.pid)))).every(
          (alive) => !alive,
        ),
      );
      this.evidence.ownedAfterCleanup = await this.ownedProcesses();
      this.evidence.trackedPidsAfterCleanup = (
        await Promise.all(
          owned.map(async (item) => ((await this.processExists(item.pid)) ? item.pid : undefined)),
        )
      ).filter((pid) => pid !== undefined);
      this.evidence.cleanupErrors = failures;
      this.evidence.processLogs = this.children.map((child) => ({
        pid: child.pid,
        exitCode: child.exitCode,
        signal: child.signalCode,
        output: (child as typeof child & { output?: string }).output,
      }));
      expect(failures).toHaveLength(0);
      expect(this.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(this.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    } finally {
      // Cleanup assertions must not strand a server if graceful teardown failed.
      for (const item of await this.ownedProcesses()) {
        try {
          process.kill(item.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
      for (const child of this.children) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
      await pause(200);
      this.evidence.finalOwnedProcesses = await this.ownedProcesses();
      await mkdir(artifacts, { recursive: true });
      await writeFile(
        join(
          artifacts,
          this.name === "daemon-shell" ? "daemon-cleanup.json" : `${this.name}-cleanup.json`,
        ),
        JSON.stringify(this.evidence, null, 2),
      );
      await rm(this.folder, { recursive: true, force: true });
    }
  }
}
