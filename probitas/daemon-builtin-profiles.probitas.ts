import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const rawFixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const args = ["--owned-fixture", "one argv value with spaces", "$HOME; literal only", "日本語"];
type Provider = "pi" | "opencode";
type Native = {
  phase: string;
  pid: number;
  cwd: string;
  home?: string;
  args?: string[];
  text?: string;
  session?: string;
  requestedCwd?: string;
};
async function native(d: DaemonCase, provider: Provider): Promise<Native[]> {
  return (await readFile(join(d.folder, `builtin-${provider}.jsonl`), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function open(provider: Provider) {
  return DaemonCase.open(`daemon-builtin-${provider}`, {
    agent: {
      name: "unrelated-raw",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", rawFixture, join(folder, "unrelated-raw.jsonl"), folder],
    },
    picker: () => ({ roots: [], ghq: false }),
    prepare: async (d) => {
      const fixture = fileURLToPath(new URL(`./${provider}-profile-agent.pl`, import.meta.url));
      await writeFile(join(d.folder, `${provider}-native`), await readFile(fixture), {
        mode: 0o700,
      });
      const agentDir = join(d.folder, "owned-pi-agent"),
        sessionDir = join(d.folder, "owned-pi-sessions");
      await mkdir(agentDir);
      await mkdir(sessionDir);
      Object.assign(d.env, {
        PI_CODING_AGENT_DIR: agentDir,
        PI_CODING_AGENT_SESSION_DIR: sessionDir,
      });
    },
  });
}
export default (["pi", "opencode"] as const).map((provider) =>
  scenario(`builtin-profile-${provider}-managed-native-turn`, {
    tags: ["profiles", "builtin", provider, "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open(provider), { timeout: 90000 })
    .step(
      "Save a managed native program and literal arguments, then render its actual adapter-translated first and subsequent prompts",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const profileId = `owned-${provider}`;
        await b.page.evaluate(() => {
          location.hash = "#/settings/profiles";
        });
        const pane = b.page.locator(".settings-pane");
        await pane
          .getByRole("heading", { name: "Profiles", exact: true })
          .waitFor({ timeout: 5000 });
        await pane.getByRole("button", { name: "New profile", exact: true }).click();
        await pane.getByLabel("Profile name", { exact: true }).fill(profileId);
        await pane
          .getByLabel("Agent type", { exact: true })
          .selectOption(provider, { timeout: 5000 });
        await pane
          .getByLabel("Native program", { exact: true })
          .fill(join(d.folder, `${provider}-native`));
        await pane.getByLabel("Additional arguments", { exact: true }).fill(JSON.stringify(args));
        expect(await pane.getByLabel("Account directory", { exact: true }).count()).toBe(0);
        if (provider === "pi")
          await pane.getByLabel("Initial model", { exact: true }).fill("fixture/owned-1");
        else expect(await pane.getByLabel("Initial model", { exact: true }).count()).toBe(0);
        await pane.getByRole("button", { name: "Save profile", exact: true }).click();
        await b.page.waitForFunction(
          (id) => {
            const select = document.querySelector<HTMLSelectElement>(
              '.settings-pane select[aria-label="Profile"]',
            );
            const name = document.querySelector<HTMLInputElement>(
              '.settings-pane input[aria-label="Profile name"]',
            );
            return select?.value === id && name?.value === id && name.readOnly;
          },
          profileId,
          { timeout: 15000 },
        );
        expect(
          JSON.parse(await pane.getByLabel("Additional arguments", { exact: true }).inputValue()),
        ).toEqual(args);
        for (const name of ["Check sign-in", "Sign in"])
          expect(await pane.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
        await b.page.evaluate((cwd) => {
          location.hash = `#/new/${encodeURIComponent(cwd)}`;
        }, d.worktree);
        const draft = b.page.locator(".content-pane");
        await draft.locator(".draft-input").waitFor();
        await draft.locator('select[aria-label="Agent setup"]').selectOption(profileId);
        const first = `${provider.toUpperCase()}_FIRST 日本語`;
        await draft.locator(".draft-input").fill(first);
        await d.until(async () =>
          draft.getByRole("button", { name: "Start the session", exact: true }).isEnabled(),
        );
        await draft.getByRole("button", { name: "Start the session", exact: true }).click();
        await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
        const chat = b.page.locator(".content-pane adroit-chat");
        const prefix = provider === "pi" ? "PI_ECHO" : "OPENCODE_ECHO";
        await chat.getByText(`${prefix}: ${first}`, { exact: true }).waitFor({ timeout: 20000 });
        await d.until(async () =>
          (await native(d, provider)).some(
            (event) => event.phase === "prompt" && event.text === first,
          ),
        );
        const second = `${provider.toUpperCase()}_SECOND 日本語`;
        await chat.locator("textarea").fill(second);
        await chat.getByRole("button", { name: "Send", exact: true }).click();
        await chat.getByText(`${prefix}: ${second}`, { exact: true }).waitFor({ timeout: 20000 });
        const log = await native(d, provider);
        const turns = log.filter(
          (event) => event.phase === "prompt" && (event.text === first || event.text === second),
        );
        expect(turns.map((event) => event.text)).toEqual([first, second]);
        expect(new Set(turns.map((event) => event.pid)).size).toBe(1);
        const boot = log.find(
          (event) => event.phase === "boot" && event.pid === turns[0].pid,
        ) as Native;
        expect(boot.cwd).toBe(d.worktree);
        expect(boot.home).toBe(process.env.HOME);
        expect(boot.args?.slice(-args.length)).toEqual(args);
        if (provider === "pi") {
          expect(boot.args?.slice(0, 2)).toEqual(["--mode", "rpc"]);
          expect(boot.args?.[(boot.args?.indexOf("--model") ?? -2) + 1]).toBe("fixture/owned-1");
        } else {
          expect(boot.args).toEqual(["acp", ...args]);
          expect(
            log.find((event) => event.phase === "new" && event.pid === boot.pid)?.requestedCwd,
          ).toBe(d.worktree);
        }
        expect(log.filter((event) => event.phase === "unexpected")).toHaveLength(0);
        b.evidence.managed = {
          provider,
          profileId,
          runtime: new URL(b.page.url()).hash,
          boot,
          turns,
          native: log,
          syntheticOnly: true,
        };
        await d.capture(`daemon-builtin-${provider}-echo`);
        expect(b.errors).toHaveLength(0);
        await d[Symbol.asyncDispose]();
        expect(d.evidence.terminalsAfterCleanup).toBe("");
        expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
        expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
      },
    )
    .build(),
);
