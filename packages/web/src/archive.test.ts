import { expect, it } from "vitest";
import { archivePeriod } from "./archive.ts";

/** Noon on a day of the local calendar. */
const day = (year: number, month: number, date: number) =>
  new Date(year, month - 1, date, 12).getTime();

// A Thursday.
const NOW = day(2026, 11, 19);

const named = (at: number, now = NOW) => archivePeriod(at, now).name;

it("puts what was closed in days, weeks, months and years, the coarser the longer ago", () => {
  expect(named(day(2026, 11, 19))).toBe("Today");
  expect(named(day(2026, 11, 18))).toBe("Yesterday");
  expect(named(day(2026, 11, 17))).toBe("This week");
  expect(named(day(2026, 11, 16))).toBe("This week");
  expect(named(day(2026, 11, 15))).toBe("Last week");
  expect(named(day(2026, 11, 9))).toBe("Last week");
  expect(named(day(2026, 11, 8))).toBe("2026-11");
  expect(named(day(2026, 1, 1))).toBe("2026-01");
  expect(named(day(2025, 12, 31))).toBe("2025");
});

it("changes the day at midnight, not after so many hours", () => {
  const early = new Date(2026, 10, 19, 0, 1).getTime();
  expect(named(new Date(2026, 10, 18, 23, 59).getTime(), early)).toBe("Yesterday");
  expect(named(new Date(2026, 10, 19, 0, 0).getTime(), early)).toBe("Today");
});

it("calls the day before yesterday even across weeks and years", () => {
  expect(named(day(2026, 11, 15), day(2026, 11, 16))).toBe("Yesterday");
  expect(named(day(2025, 12, 31), day(2026, 1, 1))).toBe("Yesterday");
  expect(named(day(2025, 12, 30), day(2026, 1, 1))).toBe("This week");
});

it("takes what another machine's clock puts ahead as closed today", () => {
  expect(named(day(2026, 11, 20))).toBe("Today");
});

it("tells the days and the week still going from the ones over", () => {
  const recent = (at: number) => archivePeriod(at, NOW).recent;
  expect(recent(day(2026, 11, 19))).toBe(true);
  expect(recent(day(2026, 11, 16))).toBe(true);
  expect(recent(day(2026, 11, 10))).toBe(false);
  expect(recent(day(2025, 5, 5))).toBe(false);
});
