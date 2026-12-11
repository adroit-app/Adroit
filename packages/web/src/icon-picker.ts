// A button showing an icon that opens, over what is below it, the icons to
// pick from, filtered by name; one of the choices is no icon at all.

import { element } from "./dom.ts";
import { ICON_NAMES, type IconName, icon } from "./icons.ts";

export interface IconPicking {
  current: IconName | null;
  /** The tip of the button. */
  title: string;
  /** The tip of the choice of no icon. */
  none: string;
  pick(icon: IconName | null): void;
}

/** The names of `names` that contain `filter`, ignoring case and the spaces around it. */
export function iconsMatching(names: readonly IconName[], filter: string): IconName[] {
  const wanted = filter.trim().toLowerCase();
  return names.filter((name) => name.includes(wanted));
}

export function iconPicker(picking: IconPicking): HTMLElement {
  const face = () =>
    picking.current === null
      ? element("span", { className: "dl-no-icon" }, "–")
      : icon(picking.current, 15);
  const button = element(
    "button",
    { type: "button", className: "dl-icon-pick", title: picking.title, ariaLabel: picking.title },
    face(),
    icon("chevron-down", 11),
  );
  button.dataset.key = "icon-pick";
  button.setAttribute("aria-expanded", "false");
  const holder = element("span", { className: "dl-icon-picker" }, button);
  let pop: HTMLElement | undefined;
  let scrim: HTMLElement | undefined;
  const close = (refocus: boolean) => {
    pop?.remove();
    scrim?.remove();
    pop = undefined;
    scrim = undefined;
    button.classList.remove("on");
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  };
  const choice = (name: IconName | null) => {
    const one = element(
      "button",
      {
        type: "button",
        className: `dl-icon${name === picking.current ? " on" : ""}`,
        title: name ?? picking.none,
        ariaLabel: name ?? picking.none,
        role: "option",
      },
      name === null ? element("span", { className: "dl-no-icon" }, "–") : icon(name, 15),
    );
    one.setAttribute("aria-selected", String(name === picking.current));
    one.addEventListener("click", () => {
      close(true);
      picking.pick(name);
    });
    return one;
  };
  const open = () => {
    const filter = element("input", {
      type: "search",
      className: "dl-icon-filter",
      placeholder: "Filter icons by name",
      ariaLabel: "Filter icons by name",
    });
    const icons = element("div", { className: "dl-icons", role: "listbox", ariaLabel: "Icons" });
    const list = () =>
      icons.replaceChildren(
        choice(null),
        ...iconsMatching(ICON_NAMES, filter.value).map((name) => choice(name)),
      );
    list();
    filter.addEventListener("input", list);
    pop = element("div", { className: "dl-icon-pop" }, filter, icons);
    pop.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    scrim = element("div", { className: "dl-scrim" });
    scrim.addEventListener("click", () => close(false));
    holder.append(scrim, pop);
    button.classList.add("on");
    button.setAttribute("aria-expanded", "true");
    filter.focus();
  };
  button.addEventListener("click", () => (pop ? close(false) : open()));
  return holder;
}
