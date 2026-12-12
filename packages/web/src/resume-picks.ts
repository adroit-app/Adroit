import type { SettingPick } from "@adroit-app/chat-core";
import { showContextMenu } from "./context-menu.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";

/** An ACP value a session starts with, as a start's config options carry it. */
export interface StartValue {
  configId: string;
  type: "id";
  value: string;
}

/** What the card shows for each setting, chosen or as the session ran, in the agent's order of its options. */
export function resumeValues(
  picks: readonly SettingPick[],
  chosen: ReadonlyMap<string, string>,
): StartValue[] {
  return picks.flatMap(({ option }) => {
    const picked = chosen.get(option.configId);
    const value =
      picked !== undefined && option.choices.some((one) => one.value === picked)
        ? picked
        : option.current;
    return option.choices.some((one) => one.value === value)
      ? [{ configId: option.configId, type: "id" as const, value }]
      : [];
  });
}

/**
 * The mode, model and effort a stopped session continues with, each a button
 * that opens its choices in place; `chosen` holds what is picked.
 */
export function resumePicks(
  picks: readonly SettingPick[],
  chosen: Map<string, string>,
): HTMLElement {
  const row = element("span", { className: "composer-picks" });
  for (const pick of picks) {
    const { option } = pick;
    const name = () => {
      const value = chosen.get(option.configId) ?? option.current;
      return option.choices.find((one) => one.value === value)?.name ?? pick.value;
    };
    const label = element("span", {}, name());
    const chevron = icon("chevron-down", 12);
    chevron.classList.add("composer-pick-chevron");
    const button = element(
      "button",
      {
        type: "button",
        className: "composer-pick",
        title: pick.label,
        ariaLabel: `${pick.label}: ${name()}`,
        ariaHasPopup: "menu",
      },
      label,
      chevron,
    );
    button.addEventListener("click", () => {
      const at = button.getBoundingClientRect();
      const now = chosen.get(option.configId) ?? option.current;
      showContextMenu(
        at.left,
        at.top - 4,
        option.choices.map((one, index) => ({
          label: one.name,
          checked: one.value === now,
          apart: index > 0 && one.group !== option.choices[index - 1]?.group,
          run: () => {
            chosen.set(option.configId, one.value);
            label.textContent = name();
            button.ariaLabel = `${pick.label}: ${name()}`;
          },
        })),
        true,
      );
    });
    row.append(button);
  }
  return row;
}
