// The startup snapshot as controls a draft can display. ACP stays in the SDK.
import type { SessionConfigOption } from "@adroit-app/chat-core";

export interface StartupControl {
  id: string;
  name: string;
  value: string | boolean;
  choices?: { value: string; name: string; group: string | null }[];
}

/** Keep native ordering and ignore option variants this client cannot draw. */
export function startupControls(snapshot: unknown): StartupControl[] {
  if (!snapshot || typeof snapshot !== "object" || !("configOptions" in snapshot)) return [];
  if (!Array.isArray(snapshot.configOptions)) return [];
  return (snapshot.configOptions as SessionConfigOption[]).flatMap((option): StartupControl[] => {
    if (!option || typeof option !== "object" || typeof option.configId !== "string") return [];
    if (option.type === "boolean") {
      const flag = option as Extract<SessionConfigOption, { type: "boolean" }>;
      return [{ id: flag.configId, name: flag.name, value: flag.currentValue }];
    }
    if (option.type !== "select") return [];
    const select = option as Extract<SessionConfigOption, { type: "select" }>;
    const choices = select.options.flatMap<NonNullable<StartupControl["choices"]>[number]>((row) =>
      "options" in row
        ? row.options.map((one) => ({ value: one.value, name: one.name, group: row.name }))
        : [{ value: row.value, name: row.name, group: null }],
    );
    if (!choices.some((one) => one.value === select.currentValue)) return [];
    return [{ id: select.configId, name: select.name, value: select.currentValue, choices }];
  });
}

/** Changed values only, in the order the agent said to apply its options. */
export function startupValues(
  controls: readonly StartupControl[],
  changes: ReadonlyMap<string, string | boolean>,
): unknown[] {
  return controls.flatMap<unknown>((control) => {
    const value = changes.get(control.id);
    if (value === undefined || value === control.value) return [];
    if (typeof control.value === "boolean") {
      return typeof value === "boolean" ? [{ configId: control.id, type: "boolean", value }] : [];
    }
    return typeof value === "string" && control.choices?.some((one) => one.value === value)
      ? [{ configId: control.id, type: "id", value }]
      : [];
  });
}
