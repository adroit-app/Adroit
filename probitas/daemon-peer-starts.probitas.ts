import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { FilterMcp } from "./mcp-filter-client.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
type Session = { id: string; code: string; cwd: string };
type Native = { phase: string; cwd: string; prompt?: { type: string; text?: string }[] };
async function events(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "peer-starts-agent.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function selected(d: DaemonCase, session: Session) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    ({ id, code, cwd }) => {
      const header = document.querySelector<HTMLElement>(".content-pane .session-tab");
      return (
        location.hash === `#/session/${id}` &&
        header?.title === cwd &&
        header.querySelector(".session-code")?.textContent?.trim() === code
      );
    },
    session,
    { timeout: 15000 },
  );
  await b.page.locator(".content-pane adroit-chat textarea").waitFor();
}
async function choose(d: DaemonCase, session: Session) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.locator(`.sidebar [data-key="session:${session.id}"]`).first().click();
  await selected(d, session);
}
async function received(d: DaemonCase, session: Session, prompt: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await d.until(async () =>
    (await events(d)).some(
      (event) =>
        event.cwd === session.cwd &&
        event.phase === "received" &&
        event.prompt?.some((block) => block.text === prompt),
    ),
  );
  await d.until(async () =>
    (await events(d)).some((event) => event.cwd === session.cwd && event.phase === "finished"),
  );
  await b.page
    .locator(`.sidebar [data-key="session:${session.id}"]`)
    .first()
    .waitFor({ state: "visible", timeout: 15000 });
}
export default scenario("peer-starts-open-only-for-the-visible-parent-and-never-replay", {
  tags: ["sessions", "mcp", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-peer-starts", {
        agent: {
          name: "peer-starts-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "peer-starts-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await writeFile(
            join(d.folder, "allow-turn-1"),
            "Complete ordinary first prompts without holding a peer turn.\n",
          );
          for (const name of ["foreground", "background", "overlay", "unrelated"])
            await mkdir(join(d.folder, name));
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Open a foreground child, keep background and unrelated starts passive, and restore the selected layout without replay",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate((cwd) => {
        location.hash = `#/new/${encodeURIComponent(cwd)}`;
      }, d.worktree);
      await b.page.locator(".content-pane .draft-input").fill("SENDER_READY");
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Start the session", exact: true })
        .click();
      await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
      const parentId = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      const own = JSON.parse(
        await readFile(join(d.state, "sessions", `${parentId}.json`), "utf8"),
      ) as { mcp_secret: string };
      const mcp = new FilterMcp(d, own.mcp_secret);
      const lookup = async (id: string) =>
        (await mcp.data<Session[]>("sessions")).find((one) => one.id === id) as Session;
      const parent = await lookup(parentId);
      const barrierNames: string[] = [];
      const watchBarrier = async (name: string) => {
        await mcp.data("rename_session", { name });
        await b.page.waitForFunction(
          ({ id, name }) =>
            document
              .querySelector(`.sidebar [data-key="session:${id}"]`)
              ?.textContent?.includes(name),
          { id: parent.id, name },
          { timeout: 15000 },
        );
        barrierNames.push(name);
        b.evidence.watchBarriers = barrierNames;
      };
      await selected(d, parent);
      await b.page.bringToFront();
      await b.page.locator(".content-pane adroit-chat textarea").focus();
      expect(await b.page.evaluate(() => document.hasFocus())).toBe(true);
      const foregroundId = (
        await mcp.data<{ id: string }>("start_session", {
          cwd: join(d.folder, "foreground"),
          agent: "peer-starts-test",
          name: "Foreground child 日本語",
          prompt: "FOREGROUND_FIRST_PROMPT",
        })
      ).id;
      const foreground = await lookup(foregroundId);
      await received(d, foreground, "FOREGROUND_FIRST_PROMPT");
      b.evidence.foreground = { parent, child: foreground, native: await events(d) };
      await selected(d, foreground).finally(async () => {
        b.evidence.foregroundSelection = {
          expected: foreground.id,
          hash: new URL(b.page.url()).hash,
          header: await b.page.locator(".content-pane .session-tab").textContent(),
        };
        await d.capture("daemon-peer-starts-foreground");
      });
      await choose(d, parent);
      await b.page.locator(".content-pane adroit-chat textarea").focus();
      const backgroundId = (
        await mcp.data<{ id: string }>("start_session", {
          cwd: join(d.folder, "background"),
          agent: "peer-starts-test",
          background: true,
          prompt: "BACKGROUND_FIRST_PROMPT",
        })
      ).id;
      const background = await lookup(backgroundId);
      await received(d, background, "BACKGROUND_FIRST_PROMPT");
      await watchBarrier("Peer starts background snapshot barrier");
      await selected(d, parent);
      b.evidence.background = {
        child: background,
        selected: parent,
        hash: new URL(b.page.url()).hash,
      };
      await d.capture("daemon-peer-starts-background-parent-kept");
      const wideViewport = b.page.viewportSize() as { width: number; height: number };
      const sessionsToggle = b.page.getByRole("button", {
        name: "Show or hide the tree",
        exact: true,
      });
      const detailsToggle = b.page.getByRole("button", {
        name: "Show or hide the details",
        exact: true,
      });
      const originalSides = {
        sessions: await sessionsToggle.getAttribute("aria-pressed"),
        details: await detailsToggle.getAttribute("aria-pressed"),
      };
      await b.page.setViewportSize({ width: 600, height: 900 });
      for (const toggle of [sessionsToggle, detailsToggle])
        if ((await toggle.getAttribute("aria-pressed")) === "true") await toggle.click();
      await b.page.locator(".content-pane adroit-chat textarea").focus();
      await sessionsToggle.click();
      await b.page.waitForFunction(
        () => {
          const side = document.querySelector(".sidebar")?.getBoundingClientRect();
          const center = document.querySelector(".center-panel")?.getBoundingClientRect();
          return (
            matchMedia("(max-width: 760px)").matches &&
            document.hasFocus() &&
            side &&
            center &&
            side.width > 0 &&
            side.right > center.left &&
            side.left < center.right &&
            side.bottom > center.top &&
            side.top < center.bottom
          );
        },
        undefined,
        { timeout: 5000 },
      );
      b.evidence.overlayBefore = await b.page.evaluate(() => ({
        hash: location.hash,
        focused: document.hasFocus(),
        narrow: matchMedia("(max-width: 760px)").matches,
        sidebar: document.querySelector(".sidebar")?.getBoundingClientRect().toJSON(),
        center: document.querySelector(".center-panel")?.getBoundingClientRect().toJSON(),
      }));
      const overlayId = (
        await mcp.data<{ id: string }>("start_session", {
          cwd: join(d.folder, "overlay"),
          agent: "peer-starts-test",
          prompt: "OVERLAY_FIRST_PROMPT",
        })
      ).id;
      const overlayChild = await lookup(overlayId);
      await received(d, overlayChild, "OVERLAY_FIRST_PROMPT");
      await watchBarrier("Peer starts covered snapshot barrier");
      b.evidence.overlayAfter = {
        child: overlayChild,
        parent,
        hash: new URL(b.page.url()).hash,
        sidebarShown: await sessionsToggle.getAttribute("aria-pressed"),
        header: await b.page.locator(".content-pane .session-tab").textContent(),
      };
      await d.capture("daemon-peer-starts-overlay-kept");
      expect(new URL(b.page.url()).hash).toBe(`#/session/${parent.id}`);
      await selected(d, parent);
      await sessionsToggle.click();
      await b.page.setViewportSize(wideViewport);
      for (const [toggle, expected] of [
        [sessionsToggle, originalSides.sessions],
        [detailsToggle, originalSides.details],
      ] as const)
        if ((await toggle.getAttribute("aria-pressed")) !== expected) await toggle.click();
      await selected(d, parent);
      expect(new URL(b.page.url()).hash).toBe(`#/session/${parent.id}`);
      await d.capture("daemon-peer-starts-overlay-closed-no-deferred-reveal");
      await choose(d, foreground);
      await b.page.locator(".content-pane adroit-chat textarea").focus();
      const unrelatedId = (
        await mcp.data<{ id: string }>("start_session", {
          cwd: join(d.folder, "unrelated"),
          agent: "peer-starts-test",
          prompt: "UNRELATED_FIRST_PROMPT",
        })
      ).id;
      const unrelated = await lookup(unrelatedId);
      await received(d, unrelated, "UNRELATED_FIRST_PROMPT");
      await watchBarrier("Peer starts unrelated snapshot barrier");
      await selected(d, foreground);
      b.evidence.unrelated = {
        child: unrelated,
        selected: foreground,
        hash: new URL(b.page.url()).hash,
      };
      await d.capture("daemon-peer-starts-unrelated-selection-kept");
      const beforeReload = await b.page.evaluate(() => ({
        hash: location.hash,
        tabs: Array.from(document.querySelectorAll<HTMLElement>('.content-tabs [role="tab"]')).map(
          (tab) => ({ id: tab.dataset.tabId, selected: tab.getAttribute("aria-selected") }),
        ),
      }));
      await b.page.reload();
      await received(d, unrelated, "UNRELATED_FIRST_PROMPT");
      await selected(d, foreground);
      const afterReload = await b.page.evaluate(() => ({
        hash: location.hash,
        tabs: Array.from(document.querySelectorAll<HTMLElement>('.content-tabs [role="tab"]')).map(
          (tab) => ({ id: tab.dataset.tabId, selected: tab.getAttribute("aria-selected") }),
        ),
      }));
      expect(afterReload).toEqual(beforeReload);
      b.evidence.reload = { before: beforeReload, after: afterReload };
      b.evidence.native = await events(d);
      b.evidence.mcp = mcp.exchanges;
      mcp.assertNoCredentialInEvidence(b.evidence);
      await d.capture("daemon-peer-starts-restored-without-replay");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
