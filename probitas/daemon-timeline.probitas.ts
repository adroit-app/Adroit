import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { FilterMcp } from "./mcp-filter-client.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const title = "Persist weighted delivery 日本語";
const description = "Keep the weighted work after the serving window disconnects.";
const note = "Verified by the real authenticated MCP client.";
type Session = { id: string; code: string; cwd: string };
type SessionRecord = { pid: number; mcp_secret: string };
type Tree = {
  task: { id: string; note: string | null };
  status: string;
  leaves: number;
  leaves_done: number;
  started_ms: number;
  ended_ms: number | null;
  history: { task: string; before: number; after: number; at_ms: number }[];
  children: Tree[];
};
type Report = { trees: Tree[]; refused: string[] };
async function record(d: DaemonCase, id: string): Promise<SessionRecord> {
  return JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8"));
}
async function select(d: DaemonCase, session: Session, choose = true) {
  const b = d.browser as NonNullable<typeof d.browser>;
  if (new URL(b.page.url()).hash !== `#/session/${session.id}`)
    await b.page.locator(`.sidebar [data-key="session:${session.id}"]`).first().click();
  await b.page.waitForFunction(
    ({ id, cwd, code }) => {
      const tab = document.querySelector<HTMLElement>(".content-pane .session-tab");
      return (
        location.hash === `#/session/${id}` &&
        tab?.title === cwd &&
        tab.querySelector(".session-code")?.textContent?.trim() === code
      );
    },
    session,
    { timeout: 15000 },
  );
  const tab = b.page
    .locator(".details > .details-own")
    .getByRole("tab", { name: "Timeline", exact: true });
  if (choose) await tab.click();
  else expect(await tab.getAttribute("aria-selected")).toBe("true");
}
async function card(d: DaemonCase, state: string, percent: number) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    ({ state, percent }) => {
      const tree = document.querySelector<HTMLElement>(
        '.details > .details-own .timeline-tree[data-id="goal"]',
      );
      return (
        tree?.dataset.state === state &&
        tree.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ===
          String(percent)
      );
    },
    { state, percent },
    { timeout: 15000 },
  );
  const tree = b.page.locator('.details > .details-own .timeline-tree[data-id="goal"]');
  await tree.waitFor({ state: "visible", timeout: 5000 });
  expect(await tree.locator(".timeline-heading").textContent()).toContain(title);
  expect(
    await tree
      .getByRole("progressbar", { name: `${title} progress`, exact: true })
      .getAttribute("aria-valuenow"),
  ).toBe(String(percent));
  return tree;
}
export default scenario("weighted-timeline-persists-across-server-host-boundaries", {
  tags: ["timeline", "mcp", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-timeline", {
        agent: {
          name: "timeline-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "timeline-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
      }),
    { timeout: 90000 },
  )
  .step(
    "Persist weighted operations, inspect caller isolation and folded completion, then reload through a new server",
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
      const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      const own = await record(d, id);
      const mcp = new FilterMcp(d, own.mcp_secret);
      await mcp.data("rename_session", { name: "Timeline owner 日本語" });
      const otherId = (
        await mcp.data<{ id: string }>("start_session", {
          cwd: d.worktree,
          agent: "timeline-test",
          prompt: "SENDER_READY",
        })
      ).id;
      const otherRecord = await record(d, otherId);
      const other = new FilterMcp(d, otherRecord.mcp_secret);
      const sessions = await mcp.data<Session[]>("sessions");
      const selected = sessions.find((session) => session.id === id) as Session;
      const neighbor = sessions.find((session) => session.id === otherId) as Session;
      const initial = await mcp.data<Report>("timeline_tasks", {
        ops: [
          { op: "add", id: "goal", title, description },
          {
            op: "add",
            id: "done",
            parent: "goal",
            title: "Completed delivery",
            status: "completed",
            weight: 3,
          },
          {
            op: "add",
            id: "remaining",
            parent: "goal",
            title: "Remaining receipt",
            status: "in_progress",
            weight: 1,
          },
        ],
      });
      expect(initial.refused).toHaveLength(0);
      expect(initial.trees).toHaveLength(1);
      expect(initial.trees[0].status).toBe("in_progress");
      expect(initial.trees[0].leaves).toBe(2);
      expect(initial.trees[0].leaves_done).toBe(1);
      expect(initial.trees[0].started_ms).toBeGreaterThan(0);
      expect(initial.trees[0].ended_ms).toBe(null);
      await select(d, selected);
      const weighted = await card(d, "in_progress", 75);
      expect(await weighted.textContent()).toContain("1 / 2 steps complete");
      const remaining = weighted.locator('.timeline-task[data-id="remaining"]');
      await remaining.locator("summary").click();
      const partial = await mcp.data<Report>("timeline_tasks", {
        ops: [
          { op: "update", id: "remaining", note },
          { op: "update", id: "missing-task", title: "Must never appear" },
        ],
      });
      expect(partial.refused).toHaveLength(1);
      expect(partial.refused[0]).toContain("missing-task");
      expect(
        partial.trees[0].children.find((child) => child.task.id === "remaining")?.task.note,
      ).toBe(note);
      await remaining.getByText(note, { exact: true }).waitFor();
      await weighted.locator('.timeline-task[data-id="goal"] summary').first().click();
      await weighted.getByText(description, { exact: true }).waitFor();
      b.evidence.initial = initial;
      b.evidence.partial = partial;
      await d.capture("daemon-timeline-weighted");
      expect((await other.data<{ trees: Tree[] }>("timeline")).trees).toHaveLength(0);
      await select(d, neighbor);
      expect(await b.page.locator(".details > .details-own .timeline-tree").count()).toBe(0);
      await b.page.evaluate(() => {
        location.hash = "#/new";
      });
      await b.page.locator(".content-pane .draft-input").waitFor();
      await select(d, selected, false);
      await card(d, "in_progress", 75);
      await d.capture("daemon-timeline-restored");
      const complete = await mcp.data<Report>("timeline_tasks", {
        ops: [{ op: "update", id: "remaining", status: "completed" }],
      });
      expect(complete.refused).toHaveLength(0);
      expect(complete.trees[0].status).toBe("completed");
      expect(complete.trees[0].leaves_done).toBe(2);
      expect(complete.trees[0].ended_ms ?? 0).toBeGreaterThan(0);
      expect(
        complete.trees[0].children
          .find((child) => child.task.id === "remaining")
          ?.history.some(
            (entry) =>
              entry.task === "remaining" &&
              entry.before === 0 &&
              entry.after === 1 &&
              entry.at_ms > 0,
          ),
      ).toBe(true);
      const folded = await card(d, "completed", 100);
      expect(await folded.locator('.timeline-task[data-id="remaining"]').isVisible()).toBe(false);
      await d.capture("daemon-timeline-completed-folded");
      const server = d.children[0];
      expect(server.pid).not.toBe(own.pid);
      const args = server.spawnargs.slice(1);
      const url = b.page.url();
      await b.page.goto("about:blank");
      server.kill("SIGTERM");
      await d.until(async () => server.exitCode !== null || server.signalCode !== null);
      expect(await d.processExists(own.pid)).toBe(true);
      const restarted = d.start(args);
      await d.until(async () =>
        fetch(new URL(url).origin).then(
          (response) => response.ok,
          () => false,
        ),
      );
      expect(restarted.pid).not.toBe(server.pid);
      expect((await record(d, id)).pid).toBe(own.pid);
      await b.page.goto(url);
      await select(d, selected);
      const restored = await card(d, "completed", 100);
      expect(await restored.locator('.timeline-task[data-id="remaining"]').isVisible()).toBe(false);
      await restored.locator(".timeline-heading").click();
      await restored.locator('.timeline-task[data-id="remaining"] summary').click();
      await restored.getByText(note, { exact: true }).waitFor();
      await restored.locator('.timeline-task[data-id="goal"] summary').first().click();
      await restored.getByText(description, { exact: true }).waitFor();
      const history = restored.locator('.timeline-task[data-id="remaining"]');
      expect(await history.textContent()).toContain("0% → 100%");
      const times = await history
        .locator("time[datetime]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime")));
      expect(times.length).toBeGreaterThan(0);
      expect(times.every((value) => value !== null && Number.isFinite(Date.parse(value)))).toBe(
        true,
      );
      const retained = await mcp.data<{ trees: Tree[] }>("timeline");
      expect(retained.trees).toEqual(complete.trees);
      b.evidence.completed = complete;
      b.evidence.retained = retained;
      b.evidence.renderedHistory = { text: await history.textContent(), times };
      b.evidence.restart = {
        oldServer: server.pid,
        newServer: restarted.pid,
        host: own.pid,
        survived: await d.processExists(own.pid),
      };
      b.evidence.mcp = mcp.exchanges;
      b.evidence.neighborMcp = other.exchanges;
      mcp.assertNoCredentialInEvidence(b.evidence);
      other.assertNoCredentialInEvidence(b.evidence);
      await d.capture("daemon-timeline-completed-after-restart");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
