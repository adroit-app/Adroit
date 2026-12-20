// One section an extension adds about a session's worktree, as a component of
// the details, and what is left of what extensions add.

import { onlySection } from "./added-sections.ts";
import { addedView, type RunCommand, type ShowView } from "./added-view.ts";
import type { DetailView } from "./details.ts";
import { componentInfo, type SectionComponent } from "./panel.ts";
import type { Added } from "./work.ts";

export interface AddedPart extends DetailView {
  update(added: readonly Added[]): void;
}

/** A part of the details drawing what `pick` takes of what extensions add. */
export function addedPart(
  label: string,
  pick: (added: readonly Added[]) => Added[],
  run: RunCommand,
  show: ShowView,
): AddedPart {
  const view = addedView(label, run, show);
  const element = view.element;
  element.classList.add("in-details");
  return {
    element,
    update: (added) => view.update(pick(added)),
    show() {},
    hide() {},
  };
}

export function sectionPart(
  component: SectionComponent,
  run: RunCommand,
  show: ShowView,
): AddedPart {
  const part = addedPart(
    componentInfo(component).title,
    (added) => onlySection(added, component),
    run,
    show,
  );
  part.element.classList.add("one-section");
  return part;
}
