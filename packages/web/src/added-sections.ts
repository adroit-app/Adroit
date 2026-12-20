// What extensions add about a session's worktree, by the sections it is in.

import { type SectionComponent, sectionComponent, sectionOf } from "./panel.ts";
import type { Added } from "./work.ts";

/** The sections `added` holds, as the components they are. */
export function sectionsOf(added: readonly Added[]): SectionComponent[] {
  return added.flatMap(({ extension, contributions }) =>
    contributions.flatMap((it) =>
      it.kind === "details" ? [sectionComponent(extension, it.id)] : [],
    ),
  );
}

/** What `added` holds for the section `component`, with the commands of its extension. */
export function onlySection(added: readonly Added[], component: SectionComponent): Added[] {
  const section = sectionOf(component);
  return added
    .filter((one) => one.extension === section?.extension)
    .map((one) => ({
      ...one,
      contributions: one.contributions.filter(
        (it) => it.kind === "command" || (it.kind === "details" && it.id === section?.id),
      ),
    }))
    .filter((one) => one.contributions.some((it) => it.kind === "details"));
}

/** What extensions with none of their sections among `placed` add. */
export function unplaced(added: readonly Added[], placed: readonly string[]): Added[] {
  const there = new Set(placed.map((one) => sectionOf(one)?.extension));
  return added.filter((one) => !there.has(one.extension) && one.contributions.length > 0);
}
