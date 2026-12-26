// The periods the Archived part of the tree groups closed sessions by.

export interface Period {
  /** Names it among the others. */
  key: string;
  name: string;
  /** Whether it is of the week now, whose sessions are shown without opening it. */
  recent: boolean;
}

/**
 * The period of `now` that `at` falls in, by the local calendar, whose weeks
 * begin on Monday: the longer ago, the longer the period.
 */
export function archivePeriod(at: number, now: number): Period {
  const then = new Date(at);
  const today = new Date(now);
  // Counted on the calendar, as a day may be an hour longer or shorter.
  const midnight = (back: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime();
  const sinceMonday = (today.getDay() + 6) % 7;
  if (at >= midnight(0)) return { key: "today", name: "Today", recent: true };
  if (at >= midnight(1)) return { key: "yesterday", name: "Yesterday", recent: true };
  if (at >= midnight(sinceMonday)) return { key: "this-week", name: "This week", recent: true };
  if (at >= midnight(sinceMonday + 7))
    return { key: "last-week", name: "Last week", recent: false };
  const year = String(then.getFullYear());
  const name =
    then.getFullYear() === today.getFullYear()
      ? `${year}-${String(then.getMonth() + 1).padStart(2, "0")}`
      : year;
  return { key: name, name, recent: false };
}
