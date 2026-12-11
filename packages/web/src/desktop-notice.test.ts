import { describe, expect, it } from "vitest";
import { noticeExtra, tappedNotice } from "./desktop-notice.ts";

describe("a desktop notification", () => {
  it("carries the session it tells of, and the window that told", () => {
    expect(noticeExtra({ machine: "m1", session: "s1" }, "main")).toEqual({
      machine: "m1",
      session: "s1",
      window: "main",
    });
  });

  it("when tapped, shows its session in the window that told of it", () => {
    const tapped = {
      actionId: "tap",
      notification: { id: 1, extra: noticeExtra({ machine: "m1", session: "s1" }, "main") },
    };
    expect(tappedNotice(tapped, "main")).toEqual({ machine: "m1", session: "s1" });
    expect(tappedNotice(tapped, "window-2")).toBeUndefined();
  });

  it("ignores an action other than a tap, and one that tells of nothing of the page's", () => {
    const extra = noticeExtra({ machine: "m1", session: "s1" }, "main");
    expect(tappedNotice({ actionId: "snooze", notification: { extra } }, "main")).toBeUndefined();
    expect(tappedNotice({ actionId: "tap", notification: { extra: {} } }, "main")).toBeUndefined();
    expect(tappedNotice({ actionId: "tap" }, "main")).toBeUndefined();
    expect(tappedNotice(null, "main")).toBeUndefined();
  });
});
