import { describe, expect, it } from "vitest";
import { keepScroll, type Scrolled } from "./kept-scroll.ts";

function box(scrollTop = 0, children: Scrolled[] = [], shadow?: Scrolled[]): Scrolled {
  return {
    scrollTop,
    scrollLeft: 0,
    children,
    shadowRoot: shadow ? { children: shadow } : null,
  };
}

describe("a view's scroll positions", () => {
  it("come back after the view was taken out and put back", () => {
    const inner = box(120);
    const view = box(0, [box(0, [inner])]);
    const restore = keepScroll(view);
    inner.scrollTop = 0;
    restore();
    expect(inner.scrollTop).toBe(120);
  });

  it("are kept inside a shadow root too, as a Chat's transcript is", () => {
    const transcript = box(900);
    const chat = box(0, [], [transcript]);
    const restore = keepScroll(box(0, [chat]));
    transcript.scrollTop = 0;
    restore();
    expect(transcript.scrollTop).toBe(900);
  });

  it("leave alone what was not scrolled", () => {
    const still = box(0);
    const restore = keepScroll(box(0, [still]));
    still.scrollTop = 40;
    restore();
    expect(still.scrollTop).toBe(40);
  });
});

it("restores after a reconnected renderer rebuilds its scroll follower", async () => {
  let finish!: () => void;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const transcript = box(120);
  const chat = Object.assign(box(0, [], [transcript]), {
    updateComplete: settled,
    requestUpdate() {},
  });
  const restore = keepScroll(chat);
  transcript.scrollTop = 0;
  const restoring = restore();
  transcript.scrollTop = 999;
  finish();
  await restoring;
  expect(transcript.scrollTop).toBe(120);
});

it("keeps a scrollable transcript at its oldest output too", () => {
  const transcript = Object.assign(box(), { scrollHeight: 1000, clientHeight: 100 });
  const restore = keepScroll(transcript);
  transcript.scrollTop = 900;
  restore();
  expect(transcript.scrollTop).toBe(0);
});

it("does not restore a pane closed while its renderer was settling", async () => {
  let finish!: () => void;
  const transcript = box(120);
  const chat = Object.assign(box(0, [], [transcript]), {
    updateComplete: new Promise<void>((resolve) => {
      finish = resolve;
    }),
    requestUpdate() {},
  });
  const restore = keepScroll(chat);
  let current = true;
  const restoring = restore(() => current);
  current = false;
  transcript.scrollTop = 50;
  finish();
  await restoring;
  expect(transcript.scrollTop).toBe(50);
});
