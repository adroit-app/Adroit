import { formatClock } from "@adroit-app/chat-core";

/** The time of day, with the day when it is not today's. */
export function formatWhen(at: number, now: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date(now).toDateString()) return formatClock(at);
  const day = date.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day} ${formatClock(at)}`;
}
