import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const rawFixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const accountFixture = fileURLToPath(new URL("./profiles-account-agent.pl", import.meta.url));
const rawId = "unrelated-raw";
const literalCommand = [
  "not-an-executed-program",
  "one argv value with spaces",
  "$HOME; literal only",
  "日本語",
];
const nativeArgs = ["--fixture-setting", "one value with spaces", "$HOME; literal only"];
const preserved =
  "# PROFILES_KEEP_COMMENT 日本語\n[link]\nmax_queued = 8388608 # keep this exact choice\n";
type Native = {
  args?: string[];
  home?: string;
  account?: string;
  tty?: boolean;
  loginInputReceived?: boolean;
};
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "profiles-native.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function open(name: string) {
  const d = await DaemonCase.open(`daemon-profiles-${name}`, {
    agent: {
      name: rawId,
      acpSdk: "5.6.1",
      command: (folder) => ["perl", rawFixture, join(folder, "unrelated-agent.jsonl"), folder],
    },
    picker: () => ({ roots: [], ghq: false }),
    prepare: async (test) => {
      await mkdir(join(test.folder, "selected account"));
      await writeFile(join(test.folder, "profiles-native"), await readFile(accountFixture), {
        mode: 0o700,
      });
    },
  });
  await appendFile(d.settings, `\n${preserved}`);
  return d;
}
async function profiles(page: Page) {
  await page.evaluate(() => {
    location.hash = "#/settings/profiles";
  });
  const pane = page.locator(".settings-pane");
  await pane
    .getByRole("heading", { name: "Profiles", exact: true })
    .waitFor({ state: "visible", timeout: 5000 });
  await pane.getByLabel("Profile", { exact: true }).waitFor();
  return pane;
}
async function saved(page: Page, id: string) {
  await page.waitForFunction(
    (id) => {
      const pane = document.querySelector(".settings-pane");
      const name = pane?.querySelector<HTMLInputElement>('input[aria-label="Profile name"]');
      const profile = pane?.querySelector<HTMLSelectElement>('select[aria-label="Profile"]');
      return profile?.value === id && name?.value === id && name.readOnly;
    },
    id,
    { timeout: 15000 },
  );
}
async function make(page: Page, d: DaemonCase, id: string, kind: "claude" | "command") {
  const pane = page.locator(".settings-pane");
  await pane.getByRole("button", { name: "New profile", exact: true }).click();
  await pane.getByLabel("Profile name", { exact: true }).fill(id);
  await pane.getByLabel("Agent type", { exact: true }).selectOption(kind);
  for (const name of ["Check sign-in", "Sign in"])
    expect(await pane.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
  if (kind === "command") {
    await pane.getByLabel("ACP command", { exact: true }).fill(JSON.stringify(literalCommand));
    await pane.getByLabel("ACP SDK revision", { exact: true }).fill("5.6.1");
  } else {
    await pane
      .getByLabel("Native program", { exact: true })
      .fill(join(d.folder, "profiles-native"));
    await pane
      .getByLabel("Account directory", { exact: true })
      .fill(join(d.folder, "selected account"));
    await pane.getByLabel("Additional arguments", { exact: true }).fill(JSON.stringify(nativeArgs));
  }
  await pane.getByRole("button", { name: "Save profile", exact: true }).click();
  await saved(page, id);
}
async function clean(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  expect(await readFile(join(d.folder, "unrelated-agent.jsonl"), "utf8").catch(() => "")).toBe("");
  b.evidence.native = await native(d);
  b.evidence.unrelatedRawAgentHadNoConversationEvents = true;
  const sessionRecords = (await readdir(join(d.state, "sessions")).catch(() => [])).filter(
    (name) => !name.startsWith(".") && name.endsWith(".json"),
  );
  expect(sessionRecords).toHaveLength(0);
  b.evidence.sessionRecordsBeforeCleanup = sessionRecords;
  expect(b.errors).toHaveLength(0);
  expect(await readFile(d.settings, "utf8"))
    .toContain(preserved)
    .toContain("keep_awake = false");
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
export default [
  scenario("profiles-edit-conflict-literal-argv-and-empty-registry", {
    tags: ["profiles", "settings", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("catalog"), { timeout: 90000 })
    .step(
      "Keep literal definitions and unrelated settings, refuse stale and invalid edits, then remove the final profile without fallback",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const pane = await profiles(b.page);
        await make(b.page, d, "literal-profile", "command");
        expect(
          JSON.parse(await pane.getByLabel("ACP command", { exact: true }).inputValue()),
        ).toEqual(literalCommand);
        for (const name of ["Check sign-in", "Sign in"])
          expect(await pane.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
        const beforeDuplicate = await readFile(d.settings, "utf8");
        await pane.getByRole("button", { name: "New profile", exact: true }).click();
        await pane.getByLabel("Profile name", { exact: true }).fill("literal-profile");
        await pane.getByLabel("Agent type", { exact: true }).selectOption("command");
        const duplicateCommand = JSON.stringify([
          ...literalCommand,
          "DUPLICATE_MUST_NOT_OVERWRITE",
        ]);
        await pane.getByLabel("ACP command", { exact: true }).fill(duplicateCommand);
        await pane.getByLabel("ACP SDK revision", { exact: true }).fill("5.6.1");
        await pane.getByRole("button", { name: "Save profile", exact: true }).click();
        await pane
          .getByRole("alert")
          .filter({ hasText: "already exists" })
          .waitFor({ state: "visible", timeout: 5000 });
        expect(await pane.getByLabel("Profile name", { exact: true }).inputValue()).toBe(
          "literal-profile",
        );
        expect(await pane.getByLabel("ACP command", { exact: true }).inputValue()).toBe(
          duplicateCommand,
        );
        expect(await readFile(d.settings, "utf8")).toBe(beforeDuplicate);
        b.evidence.duplicateNewRefused = {
          name: "literal-profile",
          typedCommand: duplicateCommand,
          settingsUnchanged: true,
        };
        await pane.getByRole("button", { name: "Reload profiles", exact: true }).click();
        await make(b.page, d, "work-profile", "claude");
        await d.until(async () =>
          pane.getByRole("button", { name: "Check sign-in", exact: true }).isEnabled(),
        );
        expect(await native(d)).toHaveLength(0);
        b.evidence.noImplicitNativeProbe = true;
        await pane.getByLabel("Default profile", { exact: true }).selectOption("work-profile");
        await d.until(async () =>
          (await readFile(d.settings, "utf8")).includes('default_profile = "work-profile"'),
        );
        expect(await pane.getByLabel("Default profile", { exact: true }).inputValue()).toBe(
          "work-profile",
        );
        const other = await b.page.context().newPage();
        other.on("pageerror", (error) => b.errors.push(error.message));
        other.on("console", (message) => {
          if (message.type() === "error") b.errors.push(message.text());
        });
        try {
          await other.goto(b.page.url());
          const otherPane = await profiles(other);
          await otherPane.getByLabel("Profile", { exact: true }).selectOption("work-profile");
          const draftA = [...nativeArgs, "UNSAVED_WINDOW_A"];
          const savedB = [...nativeArgs, "SAVED_WINDOW_B"];
          await pane
            .getByLabel("Additional arguments", { exact: true })
            .fill(JSON.stringify(draftA));
          for (const name of ["Check sign-in", "Sign in"])
            expect(await pane.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
          await otherPane
            .getByLabel("Additional arguments", { exact: true })
            .fill(JSON.stringify(savedB));
          await otherPane.getByRole("button", { name: "Save profile", exact: true }).click();
          await d.until(async () =>
            (await readFile(d.settings, "utf8")).includes("SAVED_WINDOW_B"),
          );
          const kept = await readFile(d.settings, "utf8");
          await pane.getByRole("button", { name: "Save profile", exact: true }).click();
          await pane
            .getByRole("alert")
            .filter({ hasText: "profiles changed" })
            .waitFor({ state: "visible", timeout: 15000 });
          expect(
            JSON.parse(await pane.getByLabel("Additional arguments", { exact: true }).inputValue()),
          ).toEqual(draftA);
          expect(await readFile(d.settings, "utf8")).toBe(kept);
          b.evidence.conflict = { staleTyped: draftA, stored: savedB, staleRefused: true };
          await pane.getByRole("button", { name: "Reload profiles", exact: true }).click();
          await pane.getByLabel("Profile", { exact: true }).selectOption("work-profile");
          await d.until(async () => {
            const text = await pane
              .getByLabel("Additional arguments", { exact: true })
              .inputValue();
            return text.includes("SAVED_WINDOW_B");
          });
          expect(
            JSON.parse(await pane.getByLabel("Additional arguments", { exact: true }).inputValue()),
          ).toEqual(savedB);
          await pane.getByLabel("Additional arguments", { exact: true }).fill('["invalid JSON"');
          await pane.getByRole("button", { name: "Save profile", exact: true }).click();
          await pane.getByRole("alert").waitFor({ state: "visible", timeout: 5000 });
          expect(await pane.getByLabel("Additional arguments", { exact: true }).inputValue()).toBe(
            '["invalid JSON"',
          );
          expect(await readFile(d.settings, "utf8")).toBe(kept);
          await pane.getByRole("button", { name: "Reload profiles", exact: true }).click();
        } finally {
          await other.close();
        }
        for (const id of ["work-profile", "literal-profile", rawId]) {
          await pane.getByLabel("Profile", { exact: true }).selectOption(id);
          await pane.getByRole("button", { name: "Delete profile", exact: true }).click();
          await b.page.waitForFunction(
            (id) =>
              !Array.from(
                document.querySelector<HTMLSelectElement>(
                  '.settings-pane select[aria-label="Profile"]',
                )?.options ?? [],
              ).some((one) => one.value === id),
            id,
            { timeout: 15000 },
          );
        }
        const choices = await pane
          .getByLabel("Profile", { exact: true })
          .locator("option")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("value")).filter(Boolean));
        expect(choices).toHaveLength(0);
        await b.page.reload();
        await profiles(b.page);
        expect(
          await pane
            .getByLabel("Profile", { exact: true })
            .locator('option[value="claude"],option[value="codex"]')
            .count(),
        ).toBe(0);
        b.evidence.catalog = {
          literalCommand,
          machineDefaultVerified: "work-profile",
          finalChoices: choices,
          noPeerLaunchClaim: true,
        };
        await clean(d);
      },
    )
    .build(),
  scenario("profiles-native-sign-in-uses-owned-account-terminal", {
    tags: ["profiles", "settings", "terminal", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("login"), { timeout: 90000 })
    .step(
      "Read synthetic account status, sign in through a real native terminal, and retain literal arguments and machine HOME",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        let pane = await profiles(b.page);
        await make(b.page, d, "owned-login", "claude");
        const status = () => pane.getByRole("status", { name: "Sign-in status", exact: true });
        await pane.getByRole("button", { name: "Check sign-in", exact: true }).click();
        await status()
          .filter({ hasText: "Signed out" })
          .waitFor({ state: "visible", timeout: 15000 });
        await pane
          .getByLabel("Additional arguments", { exact: true })
          .fill(JSON.stringify([...nativeArgs, "--fixture-unknown"]));
        await pane.getByRole("button", { name: "Save profile", exact: true }).click();
        await saved(b.page, "owned-login");
        await pane.getByRole("button", { name: "Check sign-in", exact: true }).click();
        await status().filter({ hasText: "Unknown" }).waitFor({ state: "visible", timeout: 15000 });
        await pane
          .getByLabel("Additional arguments", { exact: true })
          .fill(JSON.stringify(nativeArgs));
        await pane.getByRole("button", { name: "Save profile", exact: true }).click();
        await saved(b.page, "owned-login");
        await pane.getByRole("button", { name: "Sign in", exact: true }).click();
        const terminal = b.page.locator('.content-pane .term-view[data-state="connected"]');
        await terminal.waitFor({ timeout: 15000 });
        await terminal
          .getByText("Synthetic sign-in: type OWNED_PROFILE_LOGIN then Enter", { exact: false })
          .waitFor({ timeout: 15000 });
        const input = terminal.getByRole("textbox", { name: "Terminal input", exact: true });
        await input.pressSequentially("OWNED_PROFILE_LOGIN");
        await input.press("Enter");
        await d.until(async () => (await native(d)).some((entry) => entry.loginInputReceived));
        expect(await readFile(join(d.folder, "selected account", "signed-in.marker"), "utf8")).toBe(
          "Synthetic owned sign-in only\n",
        );
        pane = await profiles(b.page);
        await pane.getByLabel("Profile", { exact: true }).selectOption("owned-login");
        await pane.getByRole("button", { name: "Check sign-in", exact: true }).click();
        await status()
          .filter({ hasText: "Signed in" })
          .waitFor({ state: "visible", timeout: 15000 });
        const log = await native(d);
        const invocations = log.filter((entry) => entry.args);
        expect(invocations.length).toBeGreaterThan(2);
        const machineHome = invocations[0].home;
        expect(typeof machineHome).toBe("string");
        for (const entry of invocations) {
          expect(entry.account).toBe(join(d.folder, "selected account"));
          expect(entry.home).toBe(machineHome).not.toBe(entry.account);
          expect(entry.args?.slice(0, nativeArgs.length)).toEqual(nativeArgs);
        }
        expect(invocations.filter((entry) => entry.args?.includes("login"))).toHaveLength(1);
        expect(invocations.find((entry) => entry.args?.includes("login"))?.tty).toBe(true);
        expect(
          invocations
            .filter((entry) => entry.args?.includes("auth") && !entry.args.includes("login"))
            .every((entry) => !entry.tty),
        ).toBe(true);
        b.evidence.syntheticSignIn = {
          status: "Signed in",
          account: join(d.folder, "selected account"),
          noConversationStarted: true,
        };
        await clean(d);
      },
    )
    .build(),
  scenario("profiles-unsaved-form-survives-link-reconnect", {
    tags: ["profiles", "settings", "reconnect", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("reconnect"), { timeout: 90000 })
    .step(
      "Keep the exact unsaved form through a live Link reconnect and save through its replacement sender",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const pane = await profiles(b.page);
        await pane.getByLabel("Profile", { exact: true }).selectOption(rawId);
        const command = pane.getByLabel("ACP command", { exact: true });
        const unsaved = '["UNSAVED_RECONNECT"';
        await command.fill(unsaved);
        const beforeHash = new URL(b.page.url()).hash;
        const server = d.children[0];
        const args = server.spawnargs.slice(1);
        const origin = new URL(b.page.url()).origin;
        const disconnectErrorStart = b.errors.length;
        server.kill("SIGTERM");
        await d.until(async () => server.exitCode !== null || server.signalCode !== null);
        await b.page.locator(".banner").waitFor({ state: "visible", timeout: 15000 });
        const restarted = d.start(args);
        await d.until(async () =>
          fetch(origin).then(
            (response) => response.ok,
            () => false,
          ),
        );
        await b.page.locator(".banner").waitFor({ state: "detached", timeout: 20000 });
        const disconnectDiagnostics = b.errors.slice(disconnectErrorStart);
        const socket = new URL(origin);
        socket.protocol = socket.protocol === "https:" ? "wss:" : "ws:";
        const refusedConnection = `WebSocket connection to '${socket.href}' failed: Error in connection establishment: net::ERR_CONNECTION_REFUSED`;
        const expectedDiagnostics = disconnectDiagnostics.filter(
          (message) => message === refusedConnection,
        );
        const unexpectedDiagnostics = disconnectDiagnostics.filter(
          (message) => message !== refusedConnection,
        );
        b.evidence.expectedDisconnectDiagnostics = {
          origin,
          interval: "owned server termination through the reconnected banner removal",
          messages: expectedDiagnostics,
          unexpected: unexpectedDiagnostics,
        };
        expect(unexpectedDiagnostics).toHaveLength(0);
        // Only this exact owned endpoint's refused connection during the intentional outage is expected.
        b.errors.splice(disconnectErrorStart, disconnectDiagnostics.length);
        await pane.getByRole("heading", { name: "Profiles", exact: true }).waitFor();
        b.evidence.reconnect = {
          oldServer: server.pid,
          newServer: restarted.pid,
          beforeHash,
          afterHash: new URL(b.page.url()).hash,
          expectedDraft: unsaved,
          actualDraft: await command.inputValue(),
        };
        await d.capture("daemon-profiles-unsaved-after-reconnect");
        expect(new URL(b.page.url()).hash).toBe(beforeHash);
        expect(await command.inputValue()).toBe(unsaved);
        const changed = [...literalCommand, "NEW_LINK_SAVE"];
        await command.fill(JSON.stringify(changed));
        await pane.getByRole("button", { name: "Save profile", exact: true }).click();
        await d.until(async () => (await readFile(d.settings, "utf8")).includes("NEW_LINK_SAVE"));
        expect(JSON.parse(await command.inputValue())).toEqual(changed);
        b.evidence.replacementLinkSave = { command: changed, persisted: true };
        await clean(d);
      },
    )
    .build(),
  scenario("profiles-mobile-form-has-usable-width", {
    tags: ["profiles", "settings", "mobile", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("mobile"), { timeout: 90000 })
    .step(
      "Keep the profile name field usable and entirely on screen at a phone viewport",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await b.page.setViewportSize({ width: 375, height: 812 });
        const pane = await profiles(b.page);
        await pane.getByRole("button", { name: "New profile", exact: true }).click();
        const name = pane.getByLabel("Profile name", { exact: true });
        await name.fill("mobile-unsaved-profile");
        await name.scrollIntoViewIfNeeded();
        const box = await name.boundingBox();
        b.evidence.mobileForm = {
          viewport: b.page.viewportSize(),
          box,
          value: await name.inputValue(),
        };
        await d.capture("daemon-profiles-mobile-form");
        expect(box).not.toBe(null);
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(280);
        expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0) <= 375).toBe(true);
        expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
        expect((box?.y ?? 0) + (box?.height ?? 0) <= 812).toBe(true);
        await clean(d);
      },
    )
    .build(),
];
