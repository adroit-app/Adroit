// The startup snapshot as config options a draft's composer can pick from.
import type { SessionConfigOption } from "@adroit-app/chat-core";

type Select = Extract<SessionConfigOption, { type: "select" }>;

/** The options a snapshot offers, as the agent wrote and ordered them, without any of a malformed or unknown kind. */
export function startupOptions(snapshot: unknown): SessionConfigOption[] {
  if (!snapshot || typeof snapshot !== "object" || !("configOptions" in snapshot)) return [];
  if (!Array.isArray(snapshot.configOptions)) return [];
  return (snapshot.configOptions as SessionConfigOption[]).filter(
    (option) =>
      option !== null &&
      typeof option === "object" &&
      typeof option.configId === "string" &&
      (option.type === "boolean" ||
        (option.type === "select" && Array.isArray((option as Select).options))),
  );
}

/** `options` with `configId` at `value`; throws when the agent does not offer it. */
export function withStartupValue(
  options: readonly SessionConfigOption[],
  configId: string,
  value: string | boolean,
): SessionConfigOption[] {
  const option = options.find((one) => one.configId === configId);
  if (!option || !offers(option, value)) throw new Error("The agent does not offer this choice");
  return options.map((one) =>
    one === option ? ({ ...one, currentValue: value } as SessionConfigOption) : one,
  );
}

/** What was picked away from what the agent offered, in the order the agent said to apply its options. */
export function startupValues(
  offered: readonly SessionConfigOption[],
  picked: readonly SessionConfigOption[],
): unknown[] {
  return offered.flatMap<unknown>((option) => {
    const value = picked.find((one) => one.configId === option.configId)?.currentValue;
    if (value === undefined || value === option.currentValue) return [];
    return [
      { configId: option.configId, type: option.type === "boolean" ? "boolean" : "id", value },
    ];
  });
}

function offers(option: SessionConfigOption, value: string | boolean): boolean {
  if (option.type === "boolean") return typeof value === "boolean";
  return (option as Select).options.some((row) =>
    "options" in row ? row.options.some((one) => one.value === value) : row.value === value,
  );
}
