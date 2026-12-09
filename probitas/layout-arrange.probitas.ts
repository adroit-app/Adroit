import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { BrowserCase } from "./browser.ts";

const target =
  process.env.ADROIT_LAYOUT_URL ??
  new URL(
    "../dist/storybook/iframe.html?id=content--tabs-and-splits&viewMode=story&globals=theme:dark",
    import.meta.url,
  ).href;

type Node = { kind: "pane"; id: string } | { kind: "split"; first: Node; second: Node };
type Layout = { active: string; tabs: { id: string; focused: string; root: Node }[] };
const state = async (page: Page): Promise<Layout> =>
  JSON.parse((await page.locator("script.layout-state").textContent()) ?? "null");
const leaves = (node: Node): string[] =>
  node.kind === "pane" ? [node.id] : [...leaves(node.first), ...leaves(node.second)];
const selected = (layout: Layout) =>
  layout.tabs.find((tab) => tab.id === layout.active) as Layout["tabs"][number];
const pane = (page: Page, id: string) => page.locator(`.content-pane[data-pane-id="${id}"]`);
async function intact(page: Page) {
  return page.evaluate(() => {
    const saved = (
      window as typeof window & {
        __arrangeViews: { id: string; pane: Element; input: HTMLTextAreaElement; value: string }[];
      }
    ).__arrangeViews;
    return saved.map((item) => ({
      id: item.id,
      pane: document.querySelector(`[data-pane-id="${item.id}"]`) === item.pane,
      input: item.pane.querySelector("textarea") === item.input,
      value: item.input.value === item.value,
    }));
  });
}

export default scenario("layout-arrange-retained-panes", { tags: ["layout", "browser", "fixture"] })
  .resource("browser", () =>
    BrowserCase.open("layout-arrange", false, {
      target,
      readySelector: '[data-layout-ready="true"]',
    }),
  )
  .step(
    "Expose the native pane arrangement selector beside the existing split controls",
    async ({ resources: { browser: b } }) => {
      expect(await b.page.getByRole("button", { name: "Split right", exact: true }).count()).toBe(
        1,
      );
      const found = await b.page.getByLabel("Arrange panes", { exact: true }).count();
      b.evidence.arrangeControl = { found, panes: await b.page.locator(".content-pane").count() };
      expect(found).toBe(1);
      expect(b.errors).toHaveLength(0);
      return { ready: true };
    },
  )
  .step(
    "Equalize three columns, exchange focused slots and rotate whole mounted views",
    async ({ resources: { browser: b }, previous }) => {
      expect(previous.ready).toBe(true);
      await b.page.getByRole("button", { name: "Split right", exact: true }).click();
      await b.page.getByRole("button", { name: "Split right", exact: true }).click();
      const initial = await state(b.page);
      const ids = leaves(selected(initial).root);
      expect(ids).toHaveLength(3);
      for (const [index, id] of ids.entries())
        await pane(b.page, id).getByLabel("Fixture input").fill(`Unsent 日本語 ${index}`);
      await b.page.evaluate(() => {
        (window as typeof window & { __arrangeViews: unknown }).__arrangeViews = Array.from(
          document.querySelectorAll(".content-pane"),
        ).map((pane) => {
          const input = pane.querySelector("textarea") as HTMLTextAreaElement;
          return { id: (pane as HTMLElement).dataset.paneId, pane, input, value: input.value };
        });
      });
      const arrange = b.page.getByLabel("Arrange panes", { exact: true });
      await arrange.selectOption("equalize");
      const widths = await b.page
        .locator(".content-pane")
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
      const separators = await b.page
        .locator('.content-separator[aria-orientation="vertical"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
      b.evidence.equalized = { widths, separators };
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
      const handle = b.page.locator('.content-separator[aria-orientation="vertical"]').first();
      const beforeDrag = await handle.boundingBox();
      expect(beforeDrag).not.toBeNull();
      const handleBox = beforeDrag as NonNullable<typeof beforeDrag>;
      const x = handleBox.x + handleBox.width / 2;
      const y = handleBox.y + handleBox.height / 2;
      await b.page.mouse.move(x, y);
      await b.page.mouse.down();
      await b.page.mouse.move(x, y + 1);
      const stationary = await handle.boundingBox();
      b.evidence.separatorStationary = { beforeDrag, stationary };
      expect(stationary).not.toBeNull();
      expect(Math.abs((stationary?.x ?? 0) + (stationary?.width ?? 0) / 2 - x)).toBeLessThanOrEqual(
        0.5,
      );
      await b.page.mouse.move(x + 30, y + 1, { steps: 8 });
      const dragged = await handle.boundingBox();
      b.evidence.separatorDrag = { beforeDrag, stationary, dragged };
      expect(dragged).not.toBeNull();
      expect(Math.abs((dragged?.x ?? 0) + (dragged?.width ?? 0) / 2 - x - 30)).toBeLessThanOrEqual(
        1,
      );
      await b.page.mouse.up();
      await arrange.selectOption("equalize");
      await arrange.selectOption("exchange");
      const exchanged = await state(b.page);
      expect(leaves(selected(exchanged).root)).toEqual([ids[0], ids[2], ids[1]]);
      expect(selected(exchanged).focused).toBe(ids[1]);
      await arrange.selectOption("rotate");
      const rotated = await state(b.page);
      expect(leaves(selected(rotated).root)).toEqual([ids[1], ids[0], ids[2]]);
      expect(selected(rotated).focused).toBe(ids[1]);
      const retained = await intact(b.page);
      b.evidence.arrangements = { initial, widths, exchanged, rotated, retained };
      expect(retained.every((item) => item.pane && item.input && item.value)).toBe(true);
      expect(b.errors).toHaveLength(0);
      return {
        ids,
        destination: initial.tabs.find((tab) => tab.id !== initial.active)?.id as string,
      };
    },
  )
  .step(
    "Move a whole pane to an edge, drag beside another and drop into a different tab",
    async ({ resources: { browser: b }, previous }) => {
      const [a, , c] = previous.ids;
      await pane(b.page, c).getByLabel("Fixture input").click();
      await b.page.getByLabel("Arrange panes", { exact: true }).selectOption("edge-left");
      const edged = await state(b.page);
      expect(leaves(selected(edged).root)[0]).toBe(c);
      expect(selected(edged).focused).toBe(c);
      const target = pane(b.page, a);
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      await pane(b.page, c)
        .locator(".content-pane-name")
        .dragTo(target, {
          targetPosition: { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) - 5 },
        });
      const dropped = await state(b.page);
      expect(leaves(selected(dropped).root)).toHaveLength(3);
      const above = await pane(b.page, a).boundingBox();
      const below = await pane(b.page, c).boundingBox();
      expect(above).not.toBeNull();
      expect(below).not.toBeNull();
      expect(below?.y ?? 0).toBeGreaterThan(above?.y ?? 0);
      expect(Math.abs((below?.x ?? 0) - (above?.x ?? 0))).toBeLessThanOrEqual(2);
      await pane(b.page, c)
        .locator(".content-pane-name")
        .dragTo(b.page.locator(`[role="tab"][data-tab-id="${previous.destination}"]`));
      const moved = await state(b.page);
      expect(moved.active).toBe(previous.destination);
      expect(leaves(selected(moved).root))
        .toContain(c)
        .toHaveLength(2);
      const retained = await intact(b.page);
      b.evidence.moves = { edged, dropped, moved, retained };
      expect(retained.every((item) => item.pane && item.input && item.value)).toBe(true);
      await b.page.getByRole("button", { name: "Restore layout", exact: true }).click();
      expect(await state(b.page)).toEqual(moved);
      expect(b.errors).toHaveLength(0);
      return { moved: c };
    },
  )
  .step(
    "Keep only the focused pane after restoring persisted placement",
    async ({ resources: { browser: b }, previous }) => {
      await pane(b.page, previous.moved).getByLabel("Fixture input").click();
      await b.page.getByLabel("Arrange panes", { exact: true }).selectOption("only");
      const only = await state(b.page);
      b.evidence.only = only;
      expect(leaves(selected(only).root)).toEqual([previous.moved]);
      expect(b.errors).toHaveLength(0);
    },
  )
  .build();
