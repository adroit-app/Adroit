// One section an extension adds about a session's worktree, as a component of
// the details.

import { onlySection } from "./added-sections.ts";
import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import type { DetailView } from "./details.ts";
import { componentInfo, type SectionComponent } from "./panel.ts";
import type { Added } from "./work.ts";

export interface AddedPart extends DetailView {
  update(added: readonly Added[]): void;
}

export function sectionPart(
  component: SectionComponent,
  run: RunCommand,
  show: ShowView,
): AddedPart {
  const view = addedView(componentInfo(component).title, run, show);
  const element = view.element;
  element.classList.add("in-details", "one-section");
  return {
    element,
    update: (added) => view.update(onlySection(added, component)),
    show() {},
    hide() {},
  };
}
