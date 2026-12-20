import { describe, expect, it } from "vitest";
import {
  accountGauges,
  contextGauge,
  picked,
  sessionGauges,
  shownGauge,
  tokenCount,
  until,
} from "./gauges.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("until", () => {
  it("says a time ahead in its two largest whole units", () => {
    expect(until(30_000)).toBe("in under a minute");
    expect(until(5 * MINUTE)).toBe("in 5 min");
    expect(until(2 * HOUR)).toBe("in 2 h");
    expect(until(4 * HOUR + 13 * MINUTE)).toBe("in 4 h 13 min");
    expect(until(DAY + 30 * MINUTE)).toBe("in 1 day");
    expect(until(3 * DAY)).toBe("in 3 days");
    expect(until(3 * DAY + 5 * HOUR)).toBe("in 3 days 5 h");
  });
});

describe("tokenCount", () => {
  it("reads a count in thousands or millions to three figures at most", () => {
    expect(tokenCount(999)).toBe("999");
    expect(tokenCount(1_000)).toBe("1k");
    expect(tokenCount(12_340)).toBe("12.3k");
    expect(tokenCount(200_000)).toBe("200k");
    expect(tokenCount(999_499)).toBe("999k");
    expect(tokenCount(999_999)).toBe("1M");
    expect(tokenCount(1_500_000)).toBe("1.5M");
  });
});

describe("shownGauge", () => {
  it("says how much is left, how much is used, and when it resets", () => {
    expect(
      shownGauge(
        { label: "Session", percent: 42, tone: "ok", resets_at: 4 * HOUR + 13 * MINUTE },
        0,
      ),
    ).toEqual({
      label: "Session",
      left: "58% left",
      used: 42,
      note: "42% used · resets in 4 h 13 min",
      severity: "normal",
    });
  });

  it("colours a gauge near or at its limit by how it stands", () => {
    expect(shownGauge({ label: "Week", percent: 85, tone: "warn" }, 0).severity).toBe("warning");
    expect(shownGauge({ label: "Week", percent: 99, tone: "fail" }, 0).severity).toBe("critical");
  });

  it("keeps a gauge past its limit within its bar and leaves nothing", () => {
    const shown = shownGauge({ label: "Requests", percent: 120, note: "60 / 50 requests" }, 0);

    expect(shown.used).toBe(100);
    expect(shown.left).toBe("0% left");
    expect(shown.note).toBe("120% used · 60 / 50 requests");
  });

  it("shows a gauge whose reset time has passed as empty and reset", () => {
    expect(
      shownGauge({ label: "Session", percent: 90, tone: "warn", resets_at: HOUR }, HOUR),
    ).toEqual({ label: "Session", left: "100% left", used: 0, note: "reset", severity: "normal" });
  });
});

describe("contextGauge", () => {
  it("says how full the conversation's context is", () => {
    expect(contextGauge({ used: 50_000, size: 200_000 })).toEqual({
      label: "Context",
      left: "75% left",
      used: 25,
      note: "25% used · 50k / 200k tokens",
      severity: "context",
    });
  });

  it("is not shown while the context's size is unknown", () => {
    expect(contextGauge({ used: 50_000, size: 0 })).toBeUndefined();
    expect(contextGauge(null)).toBeUndefined();
  });
});

describe("picked", () => {
  it("takes the gauges of the ids asked, in the order asked", () => {
    const gauges = [
      { id: "week-opus", label: "Week · Opus", percent: 1 },
      { id: "week", label: "Week", percent: 2 },
      { id: "session", label: "Session", percent: 3 },
    ];

    expect(picked(gauges, ["session", "week"]).map((gauge) => gauge.label)).toEqual([
      "Session",
      "Week",
    ]);
  });
});

describe("accountGauges", () => {
  it("takes the gauges an extension adds about the account", () => {
    const gauges = { as: "gauges" as const, gauges: [{ label: "Week", percent: 2 }] };
    expect(
      accountGauges([
        {
          extension: "adroit.usage-limits",
          subject: { kind: "account", agent: "claude" },
          contributions: [
            { kind: "details", id: "notes", title: "Notes", view: { as: "text", text: "hi" } },
            { kind: "details", id: "limits", title: "Usage limits", view: gauges },
          ],
        },
      ]),
    ).toEqual(gauges);
    expect(accountGauges([])).toBeUndefined();
  });
});

describe("sessionGauges", () => {
  const limits = {
    as: "gauges" as const,
    gauges: [
      { id: "session", label: "Session", percent: 10 },
      { id: "week-opus", label: "Week · Opus", percent: 30 },
      { id: "week", label: "Week", percent: 20 },
    ],
    link: "https://claude.ai/settings/usage",
  };

  it("shows the context on a line of its own over the session's and the week's limits", () => {
    const shown = sessionGauges({ used: 1_000, size: 10_000 }, limits, 0, [
      "context",
      "session",
      "week",
    ]);

    expect(shown.lines.map((line) => line.map((gauge) => gauge.label))).toEqual([
      ["Context"],
      ["Session", "Week"],
    ]);
    expect(shown.link).toBe("https://claude.ai/settings/usage");
  });

  it("offers the usage page only while the account's limits are shown", () => {
    const shown = sessionGauges({ used: 1_000, size: 10_000 }, undefined, 0, ["context", "week"]);

    expect(shown.lines.map((line) => line.length)).toEqual([1, 0]);
    expect(shown.link).toBeUndefined();
  });

  it("shows what is picked alone, the other limits under the named ones", () => {
    const labels = (...shows: string[]) =>
      sessionGauges({ used: 1, size: 10 }, limits, 0, shows).lines.map((line) =>
        line.map((gauge) => gauge.label),
      );
    expect(labels("week")).toEqual([[], ["Week"]]);
    expect(labels("context", "other")).toEqual([["Context"], [], ["Week · Opus"]]);
    expect(sessionGauges(null, limits, 0, ["context"]).link).toBeUndefined();
  });
});
