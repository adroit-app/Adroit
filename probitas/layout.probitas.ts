import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { BrowserCase } from "./browser.ts";

interface Pane {
  kind: "pane";
  id: string;
  resource: { kind: string; id?: string; path?: string; machine: string };
}
interface Split {
  kind: "split";
  id: string;
  axis: "rows" | "columns";
  ratio: number;
  first: Pane | Split;
  second: Pane | Split;
}
interface Layout {
  active: string | null;
  previous: string | null;
  tabs: Array<{ id: string; focused: string; root: Pane | Split }>;
}

const ready = '[data-layout-ready="true"]';
const target =
  process.env.ADROIT_LAYOUT_URL ??
  new URL(
    "../dist/storybook/iframe.html?id=content--tabs-and-splits&viewMode=story&globals=theme:dark",
    import.meta.url,
  ).href;
const fixture = (name: string) =>
  scenario(`layout-${name}`, { tags: ["layout", "browser", "fixture"] }).resource("browser", () =>
    BrowserCase.open(`layout-${name}`, false, {
      target,
      readySelector: ready,
    }),
  );

async function layout(page: Page): Promise<Layout> {
  return JSON.parse(
    (await page.locator('script.layout-state[type="application/json"]').textContent()) ?? "null",
  );
}
function panes(node: Pane | Split): Pane[] {
  return node.kind === "pane" ? [node] : [...panes(node.first), ...panes(node.second)];
}
function selected(state: Layout) {
  return state.tabs.find((tab) => tab.id === state.active) as Layout["tabs"][number];
}
async function activePaneCount(page: Page, count: number): Promise<void> {
  await page.waitForFunction(
    (wanted) => document.querySelectorAll(".content-pane").length === wanted,
    count,
  );
}

export default [
  fixture("open-and-select")
    .step(
      "Select an existing session tab and insert a new terminal tab after it",
      async ({ resources: { browser: b } }) => {
        const initial = await layout(b.page);
        expect(initial.tabs).toHaveLength(2);
        await b.page
          .getByRole("button", {
            name: "Open session A",
            exact: true,
          })
          .click();
        const selectedSession = await layout(b.page);
        expect(selectedSession.tabs).toHaveLength(2);
        expect(panes(selected(selectedSession).root)[0].resource.id).toBe("session-a");
        expect(
          await b.page.locator('.content-tabs [role="tab"][aria-selected="true"]').count(),
        ).toBe(1);
        await b.page
          .getByRole("button", {
            name: "Open terminal B",
            exact: true,
          })
          .click();
        const opened = await layout(b.page);
        expect(opened.tabs).toHaveLength(3);
        expect(opened.tabs.findIndex((tab) => tab.id === opened.active)).toBe(
          opened.tabs.findIndex((tab) => tab.id === selectedSession.active) + 1,
        );
        expect(panes(selected(opened).root)[0].resource.id).toBe("terminal-b");
        expect(b.errors).toHaveLength(0);
        b.evidence.states = { initial, selectedSession, opened };
      },
    )
    .build(),
  fixture("retain-input-across-tabs")
    .step(
      "Keep unsent input and the same mounted view when switching away and back",
      async ({ resources: { browser: b } }) => {
        const initial = await layout(b.page);
        const tab = selected(initial).id;
        const input = b.page.locator(".content-pane [data-mount-id]");
        const mountId = await input.getAttribute("data-mount-id");
        const written = `Unsent 日本語 ${crypto.randomUUID()}`;
        await input.fill(written);
        await b.page.getByRole("button", { name: "Open session A", exact: true }).click();
        await b.page.locator(`.content-tabs [role="tab"][data-tab-id="${tab}"]`).click();
        const reopened = b.page.locator(".content-pane [data-mount-id]");
        const actual = {
          value: await reopened.inputValue(),
          mountId: await reopened.getAttribute("data-mount-id"),
        };
        b.evidence.retainedInput = { written, mountId, actual };
        expect(actual).toHaveProperty("value", written).toHaveProperty("mountId", mountId);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  fixture("retain-tab-focus-on-refresh")
    .step(
      "Keep the tab button identity and keyboard focus when live labels refresh",
      async ({ resources: { browser: b } }) => {
        const before = await layout(b.page);
        const tab = b.page.locator(`.content-tabs [role="tab"][data-tab-id="${before.active}"]`);
        await tab.evaluate((node) => node.setAttribute("data-e2e-tab", "retained"));
        await tab.focus();
        await b.page
          .getByRole("button", { name: "Refresh layout", exact: true })
          .evaluate((node) => (node as HTMLButtonElement).click());
        const afterRefresh = await tab.evaluate((node) => ({
          retained: node.getAttribute("data-e2e-tab"),
          focused: document.activeElement === node,
        }));
        b.evidence.tabRefresh = { before, afterRefresh };
        expect(afterRefresh).toHaveProperty("retained", "retained").toHaveProperty("focused", true);
        await b.page.keyboard.press("ArrowLeft");
        const left = await layout(b.page);
        expect(left.active).not.toBe(before.active);
        await b.page.keyboard.press("ArrowRight");
        const right = await layout(b.page);
        expect(right.active).toBe(before.active);
        expect(await tab.evaluate((node) => document.activeElement === node)).toBe(true);
        expect(b.errors).toHaveLength(0);
        b.evidence.keyboardTabs = { left, right };
      },
    )
    .build(),
  fixture("nested-splits")
    .step(
      "Split right then below, retaining the first pane and focusing each new duplicate",
      async ({ resources: { browser: b } }) => {
        const initial = await layout(b.page);
        const original = selected(initial).focused;
        await b.page.locator(`[data-pane-id="${original}"] [data-mount-id]`).evaluate((node) => {
          node.setAttribute("data-e2e-retained", "original");
        });
        await b.page.getByRole("button", { name: "Split right", exact: true }).click();
        await activePaneCount(b.page, 2);
        const beside = await layout(b.page);
        expect(selected(beside).root).toHaveProperty("axis", "columns");
        expect(selected(beside).focused).not.toBe(original);
        expect(panes(selected(beside).root).map((pane) => pane.resource.id)).toEqual([
          "terminal-a",
          "terminal-a",
        ]);
        expect(await b.page.locator('[data-e2e-retained="original"]').count()).toBe(1);
        await b.page.getByRole("button", { name: "Split below", exact: true }).click();
        await activePaneCount(b.page, 3);
        const below = await layout(b.page);
        expect(selected(below).root).toHaveProperty("second.axis", "rows");
        expect(selected(below).focused).not.toBe(selected(beside).focused);
        expect(await b.page.locator('[data-e2e-retained="original"]').count()).toBe(1);
        expect(b.errors).toHaveLength(0);
        b.evidence.states = { initial, beside, below };
        return { original, beforeClose: below };
      },
    )
    .step(
      "Close only the focused leaf and collapse its split without remounting its neighbor",
      async ({ resources: { browser: b }, previous }) => {
        await b.page
          .locator(".content-pane.focused")
          .getByRole("button", { name: "Close pane", exact: true })
          .click();
        await activePaneCount(b.page, 2);
        const closed = await layout(b.page);
        expect(selected(closed).root).toHaveProperty("second.kind", "pane");
        expect(panes(selected(closed).root).map((pane) => pane.id)).not.toContain(
          selected(previous.beforeClose).focused,
        );
        expect(await b.page.locator('[data-e2e-retained="original"]').count()).toBe(1);
        expect(b.errors).toHaveLength(0);
        b.evidence.closed = closed;
      },
    )
    .build(),
  fixture("resize-and-restore")
    .step(
      "Drag a split border and restore the saved geometry without replacing unchanged mounts",
      async ({ resources: { browser: b } }) => {
        await b.page.getByRole("button", { name: "Split right", exact: true }).click();
        await activePaneCount(b.page, 2);
        const before = await layout(b.page);
        await b.page.locator(".content-pane [data-mount-id]").evaluateAll((nodes) => {
          nodes.forEach((node, index) => {
            node.setAttribute("data-e2e-retained", String(index));
          });
        });
        const bar = b.page
          .locator('.content-split [role="separator"][aria-orientation="vertical"]')
          .first();
        const bounds = await bar.boundingBox();
        expect(bounds).not.toBeNull();
        const box = bounds as NonNullable<typeof bounds>;
        await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await b.page.mouse.down();
        await b.page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 12 });
        await b.page.mouse.up();
        const resized = await layout(b.page);
        expect((selected(resized).root as Split).ratio).toBeGreaterThan(
          (selected(before).root as Split).ratio,
        );
        expect(await b.page.locator(".content-pane [data-e2e-retained]").count()).toBe(2);
        await b.page
          .getByRole("button", {
            name: "Restore layout",
            exact: true,
          })
          .click();
        const restored = await layout(b.page);
        expect(restored).toEqual(resized);
        expect(b.errors).toHaveLength(0);
        b.evidence.states = { before, resized, restored };
      },
    )
    .build(),
  fixture("extract-and-merge")
    .step(
      "Move a focused pane to its own tab, then merge its split tree into the previous tab",
      async ({ resources: { browser: b } }) => {
        await b.page.getByRole("button", { name: "Split right", exact: true }).click();
        await activePaneCount(b.page, 2);
        const split = await layout(b.page);
        await b.page
          .getByRole("button", {
            name: "Move pane to tab",
            exact: true,
          })
          .click();
        await activePaneCount(b.page, 1);
        const extracted = await layout(b.page);
        expect(extracted.tabs).toHaveLength(split.tabs.length + 1);
        expect(selected(extracted).focused).toBe(selected(split).focused);
        await b.page
          .getByRole("button", {
            name: "Merge previous tab",
            exact: true,
          })
          .click();
        await activePaneCount(b.page, 2);
        const merged = await layout(b.page);
        expect(merged.tabs).toHaveLength(split.tabs.length);
        expect(selected(merged).focused).toBe(selected(split).focused);
        expect(panes(selected(merged).root).map((pane) => pane.id)).toEqual(
          panes(selected(split).root).map((pane) => pane.id),
        );
        expect(b.errors).toHaveLength(0);
        b.evidence.states = { split, extracted, merged };
      },
    )
    .build(),
];
