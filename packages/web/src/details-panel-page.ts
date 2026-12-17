// The details panel's layout, arranged on a picture of the panel drawn as the
// panel draws itself: its tabs, each with the components it holds, and its
// foot, filled by dragging the components a session can be given onto it.

import "./details-panel-page.css";
import { areaLines, detailPart, panelTabButton } from "./details.ts";
import { element } from "./dom.ts";
import { iconPicker } from "./icon-picker.ts";
import { type IconName, icon } from "./icons.ts";
import {
  COMPONENT_KINDS,
  COMPONENTS,
  defaultLayout,
  folds,
  PANEL_COMPONENTS,
  type PanelComponent,
  type PanelLayout,
  type Placed,
  panelText,
} from "./panel.ts";
import {
  addTab,
  changeTab,
  type Drag,
  dropped,
  moveTab,
  placedAt,
  removeComponent,
  removeTab,
  type Slot,
  setBeside,
  setFolded,
  shiftComponent,
  slotComponents,
  type Target,
  zoneAt,
} from "./panel-layout.ts";
import { NARROW_QUERY } from "./sides.ts";

export interface PanelKeeping {
  read(): PanelLayout;
  keep(layout: PanelLayout): void;
  forget(): void;
}

const slotName = (slot: Slot) => String(slot);
const readSlot = (name: string | undefined): Slot | undefined =>
  name === "foot" ? "foot" : name === undefined || name === "" ? undefined : Number(name);

/** A drag, by the pointer: a press becomes one once the pointer is a few pixels away, so a click stays a click. */
interface Dragging {
  pressed?: { drag: Drag; x: number; y: number };
  grab?: Drag;
  over?: Target;
  ghost?: HTMLElement;
}

export function detailsPanelPage(keeping: PanelKeeping): HTMLElement {
  const narrow = matchMedia(NARROW_QUERY);
  let tab = 0;
  let chosen: { slot: Slot; at: number } | undefined;
  const dnd: Dragging = {};
  const pane = element("div", { className: "dl-pane" });
  const preview = element("div", { className: "dl-preview" });
  const side = element("div", { className: "dl-side" });
  const restore = element(
    "button",
    {
      type: "button",
      className: "button dl-restore",
      title: "Put back the tabs and the foot Adroit comes with",
    },
    icon("restore", 13),
    "Restore",
  );
  restore.dataset.key = "restore";
  restore.addEventListener("click", () => {
    keeping.forget();
    tab = 0;
    chosen = undefined;
    draw();
  });
  const previewToggle = element(
    "button",
    {
      type: "button",
      className: "button dl-preview-toggle",
      ariaExpanded: "false",
    },
    "Show preview",
  );
  previewToggle.addEventListener("click", () => {
    const shown = pane.classList.toggle("preview-shown");
    previewToggle.ariaExpanded = String(shown);
    previewToggle.textContent = shown ? "Hide preview" : "Show preview";
  });
  pane.append(
    element(
      "div",
      { className: "dl-top" },
      element(
        "p",
        { className: "settings-note dl-lead" },
        "Drag components from the list onto a tab or onto the foot, which shows under every tab; drag one placed to move it, or onto the right of another to put it beside that one. Click one to set how it shows. Sessions opened from now on are drawn so.",
      ),
      element(
        "p",
        { className: "settings-note dl-lead-phone" },
        "Tap a component to add or edit it. Choose its tab or Foot in its settings.",
      ),
      previewToggle,
      restore,
    ),
    element("div", { className: "dl-editor" }, preview, side),
  );

  const edit = (next: PanelLayout, focus?: string) => {
    keeping.keep(next);
    draw(focus);
  };
  const pickTab = (at: number) => {
    tab = at;
    chosen = undefined;
    draw();
  };

  const draw = (focus?: string) => {
    const kept = (document.activeElement as HTMLElement | null)?.dataset?.key;
    const layout = keeping.read();
    tab = Math.max(0, Math.min(tab, layout.tabs.length - 1));
    if (chosen !== undefined && slotComponents(layout, chosen.slot)?.[chosen.at] === undefined)
      chosen = undefined;
    if (chosen !== undefined && chosen.slot !== "foot" && chosen.slot !== tab) chosen = undefined;
    restore.disabled = panelText(layout) === panelText(defaultLayout());
    preview.replaceChildren(picture(layout));
    side.replaceChildren(tabBox(layout), options(layout), palette(layout));
    pane.classList.toggle("dragging", dnd.grab !== undefined);
    markDrop();
    const again = focus ?? kept;
    if (again !== undefined)
      pane.querySelector<HTMLElement>(`[data-key="${CSS.escape(again)}"]`)?.focus();
  };

  const picture = (layout: PanelLayout) => {
    const panel = element("div", { className: "app-panel details-panel dl-panel" });
    if (layout.tabs.length > 1) {
      const bar = element("div", { className: "panel-tabs", role: "tablist" });
      for (const [at, one] of layout.tabs.entries()) {
        const button = panelTabButton(one);
        button.classList.toggle("active", at === tab);
        button.setAttribute("aria-selected", String(at === tab));
        button.dataset.key = `preview-tab-${at}`;
        button.dataset.tab = String(at);
        button.addEventListener("click", () => pickTab(at));
        bar.append(button);
      }
      panel.append(bar);
    }
    panel.append(area(tab, layout.tabs[tab]?.components ?? []), area("foot", layout.foot));
    return panel;
  };

  const area = (slot: Slot, placed: readonly Placed[]) => {
    const foot = slot === "foot";
    const body = element("div", {
      className: foot ? "details-panel-foot dl-area" : "details-scroll dl-area",
    });
    body.dataset.slot = slotName(slot);
    if (foot) body.append(element("div", { className: "dl-foot-mark" }, "Foot · under every tab"));
    body.append(...areaLines(placed, (one, at) => slotView(slot, one, at, placed.length > 1)));
    const rest = element(
      "div",
      { className: `dl-rest${placed.length === 0 ? " empty" : ""}` },
      placed.length === 0
        ? foot
          ? "Nothing under the tabs. Drop components here."
          : "This tab is empty. Drop components here."
        : "",
    );
    body.append(rest);
    return body;
  };

  const slotView = (slot: Slot, placed: Placed, at: number, several: boolean) => {
    const info = COMPONENTS[placed.component];
    const part = detailPart(placed, folds(placed.component) && (several || placed.folded));
    part.body.append(specimen(placed.component));
    part.sight(true);
    const tool = (name: IconName, title: string, act: () => void, danger = false) => {
      const button = element(
        "button",
        {
          type: "button",
          className: `dl-tool${danger ? " danger" : ""}`,
          title,
          ariaLabel: title,
          tabIndex: -1,
        },
        icon(name, 11),
      );
      button.addEventListener("mousedown", (event) => event.stopPropagation());
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        act();
      });
      return button;
    };
    const view = element(
      "div",
      {
        className: "dl-slot",
        title: `${info.title}: ${info.about}`,
        tabIndex: 0,
        role: "button",
        ariaLabel: `${info.title}, placed ${slot === "foot" ? "in the foot" : "in this tab"}`,
      },
      part.element,
      element(
        "div",
        { className: "dl-slot-bar" },
        icon(info.icon, 11),
        element("span", { className: "dl-slot-name" }, info.title),
        tool("adjustments-horizontal", `Set how ${info.title} shows`, () => choose(slot, at)),
        tool(
          "x",
          `Take ${info.title} out`,
          () => {
            chosen = undefined;
            edit(removeComponent(keeping.read(), slot, at));
          },
          true,
        ),
      ),
    );
    view.dataset.slot = slotName(slot);
    view.dataset.at = String(at);
    view.dataset.key = `slot-${placed.component}`;
    view.classList.toggle("chosen", chosen?.slot === slot && chosen.at === at);
    const grabbed = dnd.grab;
    view.classList.toggle(
      "lifted",
      grabbed !== undefined && "slot" in grabbed && grabbed.slot === slot && grabbed.at === at,
    );
    view.addEventListener("mousedown", (event) => press({ slot, at }, event));
    view.addEventListener("click", () => choose(slot, at));
    view.addEventListener("keydown", (event) => {
      if (event.target !== view) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        choose(slot, at, "options-head");
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        chosen = undefined;
        edit(removeComponent(keeping.read(), slot, at));
      }
    });
    return view;
  };

  const choose = (slot: Slot, at: number, focus?: string) => {
    chosen = { slot, at };
    draw(focus);
  };

  const toolButton = (
    name: IconName,
    title: string,
    key: string,
    act: () => void,
    disabled = false,
    danger = false,
  ) => {
    const button = element(
      "button",
      { type: "button", className: `dl-tool${danger ? " danger" : ""}`, title, ariaLabel: title },
      icon(name, 13),
    );
    button.dataset.key = key;
    button.disabled = disabled;
    button.addEventListener("click", act);
    return button;
  };

  const tabBox = (layout: PanelLayout) => {
    const count = layout.tabs.length;
    const current = layout.tabs[tab];
    const name = element("input", {
      type: "text",
      className: "settings-select dl-tab-name",
      ariaLabel: "Name of the tab",
      value: current?.title ?? "",
    });
    name.dataset.key = "tab-name";
    name.addEventListener("change", () =>
      edit(changeTab(keeping.read(), tab, { title: name.value })),
    );
    return element(
      "div",
      { className: "dl-card-box" },
      element(
        "div",
        { className: "dl-box-head" },
        element("span", { className: "dl-box-title" }, `Tab ${tab + 1} of ${count}`),
        element(
          "span",
          { className: "dl-box-tools" },
          toolButton(
            "chevron-left",
            "Move this tab left",
            "tab-left",
            () => {
              const next = moveTab(keeping.read(), tab, -1);
              tab = Math.max(0, tab - 1);
              edit(next);
            },
            tab === 0,
          ),
          toolButton(
            "chevron-right",
            "Move this tab right",
            "tab-right",
            () => {
              const next = moveTab(keeping.read(), tab, 1);
              tab = Math.min(count - 1, tab + 1);
              edit(next);
            },
            tab === count - 1,
          ),
          toolButton(
            "x",
            "Remove this tab",
            "tab-remove",
            () => {
              const next = removeTab(keeping.read(), tab);
              tab = Math.max(0, tab - 1);
              chosen = undefined;
              edit(next);
            },
            count === 1,
            true,
          ),
          toolButton("plus", "Add a tab after the others", "tab-add", () => {
            tab = count;
            chosen = undefined;
            edit(addTab(keeping.read()), "tab-name");
          }),
        ),
      ),
      element(
        "div",
        { className: "dl-tab-fields" },
        iconPicker({
          current: current?.icon ?? null,
          title: "Choose the tab's icon",
          none: "No icon: the tab shows its name",
          pick: (picked) => edit(changeTab(keeping.read(), tab, { icon: picked }), "icon-pick"),
        }),
        name,
      ),
    );
  };

  const options = (layout: PanelLayout) => {
    const placed = chosen && slotComponents(layout, chosen.slot)?.[chosen.at];
    if (chosen === undefined || placed === undefined)
      return element(
        "div",
        { className: "dl-card-box dl-placeholder" },
        icon("adjustments-horizontal", 14),
        element(
          "span",
          {},
          "Choose a component to set how it shows: folded or open, beside another, and where it is placed.",
        ),
      );
    const { slot, at } = chosen;
    const info = COMPONENTS[placed.component];
    const length = slotComponents(layout, slot)?.length ?? 0;
    const toggle = (label: string, key: string, on: boolean, change: (on: boolean) => void) => {
      const box = element("input", { type: "checkbox", className: "dl-toggle" });
      box.checked = on;
      box.dataset.key = key;
      box.addEventListener("change", () => change(box.checked));
      return element("label", { className: "dl-option" }, element("span", {}, label), box);
    };
    const where = element("select", { className: "settings-select", ariaLabel: "Placed in" });
    where.dataset.key = "placed-in";
    for (const [index, one] of layout.tabs.entries()) {
      const option = element("option", { value: String(index) }, `Tab ${index + 1}: ${one.title}`);
      option.selected = slot === index;
      where.append(option);
    }
    const footOption = element("option", { value: "foot" }, "Foot, under every tab");
    footOption.selected = slot === "foot";
    where.append(footOption);
    where.addEventListener("change", () => {
      const to = readSlot(where.value);
      if (to === undefined || to === slot) return;
      const now = keeping.read();
      const moved = dropped(
        now,
        { slot, at },
        { slot: to, at: slotComponents(now, to)?.length ?? 0, beside: false },
      );
      if (to !== "foot") tab = to;
      chosen = moved.chosen;
      edit(moved.layout, "placed-in");
    });
    const head = element(
      "div",
      { className: "dl-box-head", tabIndex: -1 },
      icon(info.icon, 14),
      element("span", { className: "dl-box-title" }, info.title),
      element(
        "span",
        { className: "dl-box-tools" },
        toolButton(
          "arrow-up",
          `Move ${info.title} up`,
          "option-up",
          () => {
            chosen = { slot, at: at - 1 };
            edit(shiftComponent(keeping.read(), slot, at, -1));
          },
          at === 0,
        ),
        toolButton(
          "arrow-down",
          `Move ${info.title} down`,
          "option-down",
          () => {
            chosen = { slot, at: at + 1 };
            edit(shiftComponent(keeping.read(), slot, at, 1));
          },
          at === length - 1,
        ),
        toolButton(
          "x",
          `Take ${info.title} out`,
          "option-remove",
          () => {
            chosen = undefined;
            edit(removeComponent(keeping.read(), slot, at));
          },
          false,
          true,
        ),
      ),
    );
    head.dataset.key = "options-head";
    return element(
      "div",
      { className: "dl-card-box dl-options" },
      head,
      element("p", { className: "settings-note dl-about" }, info.about),
      element("label", { className: "dl-option" }, element("span", {}, "Placed in"), where),
      ...(folds(placed.component)
        ? [
            toggle("Starts folded", "option-folded", placed.folded, (on) =>
              edit(setFolded(keeping.read(), slot, at, on)),
            ),
          ]
        : []),
      ...(at > 0
        ? [
            toggle("Beside the one before it", "option-beside", placed.beside, (on) =>
              edit(setBeside(keeping.read(), slot, at, on)),
            ),
          ]
        : []),
    );
  };

  const palette = (layout: PanelLayout) =>
    element(
      "div",
      { className: "dl-palette" },
      element("div", { className: "dl-box-title" }, "Components"),
      element(
        "div",
        { className: "dl-palette-list" },
        ...COMPONENT_KINDS.flatMap((kind) => {
          const offered = PANEL_COMPONENTS.filter((name) => COMPONENTS[name].kind === kind);
          if (offered.length === 0) return [];
          return [
            element(
              "div",
              { className: "dl-kind" },
              element("div", { className: "dl-kind-title" }, kind),
              ...offered.map((name) => card(name, placedAt(layout, name) !== undefined)),
            ),
          ];
        }),
      ),
    );

  const card = (component: PanelComponent, placed: boolean) => {
    const info = COMPONENTS[component];
    const view = element(
      "div",
      {
        className: `dl-card${placed ? " placed" : ""}`,
        title: placed
          ? narrow.matches
            ? "Tap to edit this component"
            : "Placed already: drag it onto the panel to move it there"
          : "Tap to add to the tab shown, or drag onto the panel",
        tabIndex: 0,
        role: "button",
        ariaLabel: `${info.title}${placed ? ", placed" : ""}`,
      },
      element("span", { className: "dl-card-icon" }, icon(info.icon, 15)),
      element(
        "div",
        { className: "dl-card-text" },
        element(
          "div",
          { className: "dl-card-title" },
          info.title,
          ...(placed
            ? [element("span", { className: "dl-card-mark", title: "Placed" }, icon("check", 11))]
            : []),
        ),
        element("div", { className: "dl-card-about" }, info.about),
      ),
    );
    view.dataset.key = `card-${component}`;
    view.addEventListener("mousedown", (event) => press({ component }, event));
    const addToTab = () => {
      const now = keeping.read();
      const existing = placedAt(now, component);
      if (narrow.matches && existing) {
        if (existing.slot !== "foot") tab = existing.slot;
        chosen = existing;
        draw("options-head");
        return;
      }
      const put = dropped(
        now,
        { component },
        { slot: tab, at: slotComponents(now, tab)?.length ?? 0, beside: false },
      );
      chosen = put.chosen;
      edit(put.layout, narrow.matches ? "options-head" : undefined);
    };
    view.addEventListener("click", addToTab);
    view.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      addToTab();
    });
    return view;
  };

  const press = (drag: Drag, event: MouseEvent) => {
    if (narrow.matches || event.button !== 0) return;
    dnd.pressed = { drag, x: event.clientX, y: event.clientY };
  };

  const end = () => {
    const was = dnd.grab !== undefined;
    dnd.pressed = undefined;
    dnd.grab = undefined;
    dnd.over = undefined;
    dnd.ghost?.remove();
    dnd.ghost = undefined;
    if (was) draw();
  };

  const markDrop = () => {
    for (const one of pane.querySelectorAll(".drop-above, .drop-beside, .dl-area.target"))
      one.classList.remove("drop-above", "drop-beside", "target");
    for (const line of pane.querySelectorAll(".dl-drop-line")) line.remove();
    const over = dnd.over;
    if (over === undefined) return;
    const slotIs = `[data-slot="${slotName(over.slot)}"]`;
    pane.querySelector(`.dl-area${slotIs}`)?.classList.add("target");
    if (over.beside) {
      pane
        .querySelector(`.dl-slot${slotIs}[data-at="${over.at - 1}"]`)
        ?.classList.add("drop-beside");
      return;
    }
    const before = pane.querySelector(`.dl-slot${slotIs}[data-at="${over.at}"]`);
    if (before) before.classList.add("drop-above");
    else
      pane
        .querySelector(`.dl-area${slotIs} > .dl-rest`)
        ?.before(element("div", { className: "dl-drop-line" }));
  };

  const hover = (target: Element | null, x: number, y: number) => {
    let over: Target | undefined;
    const tabButton = target?.closest<HTMLElement>(".dl-preview .panel-tab");
    const switchTo = Number(tabButton?.dataset.tab);
    if (tabButton && Number.isInteger(switchTo) && switchTo !== tab) {
      tab = switchTo;
      chosen = undefined;
      dnd.over = undefined;
      draw();
      return;
    }
    const slotView = target?.closest<HTMLElement>(".dl-slot");
    const areaView = target?.closest<HTMLElement>(".dl-area");
    const slot = readSlot(slotView?.dataset.slot ?? areaView?.dataset.slot);
    if (slotView && slot !== undefined)
      over = zoneAt(slotView.getBoundingClientRect(), x, y, slot, Number(slotView.dataset.at));
    else if (areaView && slot !== undefined)
      over = { slot, at: slotComponents(keeping.read(), slot)?.length ?? 0, beside: false };
    const same =
      over?.slot === dnd.over?.slot &&
      over?.at === dnd.over?.at &&
      over?.beside === dnd.over?.beside;
    if (same) return;
    dnd.over = over;
    markDrop();
  };

  pane.addEventListener("mousemove", (event) => {
    const pressed = dnd.pressed;
    if (pressed === undefined) return;
    if (
      dnd.grab === undefined &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 4
    ) {
      dnd.grab = pressed.drag;
      const component =
        "component" in pressed.drag
          ? pressed.drag.component
          : slotComponents(keeping.read(), pressed.drag.slot)?.[pressed.drag.at]?.component;
      if (component === undefined) {
        end();
        return;
      }
      dnd.ghost = element(
        "div",
        { className: "dl-ghost" },
        icon(COMPONENTS[component].icon, 13),
        COMPONENTS[component].title,
      );
      document.body.append(dnd.ghost);
      draw();
    }
    if (dnd.grab === undefined) return;
    event.preventDefault();
    if (dnd.ghost) {
      dnd.ghost.style.left = `${event.clientX + 14}px`;
      dnd.ghost.style.top = `${event.clientY + 10}px`;
    }
    hover(event.target instanceof Element ? event.target : null, event.clientX, event.clientY);
  });
  pane.addEventListener("mouseup", () => {
    const { grab, over } = dnd;
    if (grab !== undefined && over !== undefined) {
      const put = dropped(keeping.read(), grab, over);
      chosen = put.chosen;
      keeping.keep(put.layout);
    }
    end();
  });
  pane.addEventListener("mouseleave", end);
  pane.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && dnd.grab !== undefined) end();
  });

  draw();
  return pane;
}

/** What a component looks like in the picture: drawn with the panel's own classes, from made-up content. */
function specimen(component: PanelComponent): HTMLElement {
  const info = COMPONENTS[component];
  const list = (items: string[]) =>
    element(
      "div",
      { className: "details-overview" },
      element(
        "section",
        { className: "details-list" },
        element("h3", { className: "details-list-title" }, `${info.title} (${items.length})`),
        element(
          "ul",
          { className: "details-list-items" },
          ...items.map((text) => element("li", { className: "details-list-item" }, text)),
        ),
      ),
    );
  switch (component) {
    case "facts":
      return element(
        "div",
        { className: "details-overview" },
        element(
          "dl",
          { className: "details-facts" },
          element("dt", { className: "details-facts-key" }, "State"),
          element(
            "dd",
            { className: "details-facts-value" },
            element("span", { className: "state-badge run" }, "Working"),
          ),
          element("dt", { className: "details-facts-key" }, "Agent"),
          element("dd", { className: "details-facts-value" }, "Claude Code"),
          element("dt", { className: "details-facts-key" }, "Folder"),
          element("dd", { className: "details-facts-value mono" }, "~/src/app"),
        ),
      );
    case "processes":
      return list(["zsh", "node server.js"]);
    case "subagents":
      return list(["Look into the failing test"]);
    case "background":
      return list(["npm run watch"]);
    case "prompts":
      return list(["Fix the expired login token", "Run the tests again"]);
    case "links":
      return list(["https://example.com/docs"]);
    case "images":
      return element(
        "div",
        { className: "details-overview" },
        element(
          "section",
          { className: "details-list" },
          element("h3", { className: "details-list-title" }, "Images (2)"),
          element(
            "div",
            { className: "details-list-items images" },
            element("span", { className: "dl-thumb" }),
            element("span", { className: "dl-thumb" }),
          ),
        ),
      );
    default:
      return element(
        "div",
        { className: "dl-specimen" },
        element(
          "div",
          { className: "dl-specimen-head" },
          icon(info.icon, 14),
          element("span", {}, info.title),
        ),
        element("p", { className: "dl-specimen-about" }, info.about),
        element("span", { className: "dl-specimen-bar" }),
        element("span", { className: "dl-specimen-bar short" }),
      );
  }
}
