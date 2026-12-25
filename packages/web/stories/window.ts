// The window the stories stand in: the machine's tree, one view open in a tab
// and pane of its own, and what the machine tells in the details.

import { type ContentView, content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import { fileView } from "../src/file-view.ts";
import { createLayout, describedBy, openResource, type Resource } from "../src/layout.ts";
import { addPrompts } from "../src/machine-add.ts";
import { machineView } from "../src/machine-view.ts";
import type { ByteChannel } from "../src/opened.ts";
import type { Session, WorkedFolder } from "../src/sessions.ts";
import { type Shell, shell } from "../src/shell.ts";
import { sidebar } from "../src/sidebar.ts";
import { sidebarFrame } from "../src/sidebar-frame.ts";
import { standing } from "../src/tree-rows.ts";
import { showView } from "../src/view-dialog.ts";
import { ADDED, fakeFileStreams, NOW, README, SESSIONS } from "./machine.ts";

export interface Framed {
  /** The session marked as shown. */
  shown?: string | undefined;
  sessions?: readonly Session[];
  folders?: readonly WorkedFolder[];
  hideFolder?(path: string): void;
}

/** The frame with the machine's sessions in its tree. */
export function framed({
  shown,
  sessions = SESSIONS,
  folders = [],
  hideFolder = () => {},
}: Framed = {}): Shell {
  const frame = shell();
  const tree = sidebar(() => NOW, { name: "mac-studio" }, undefined, {
    at: (hash) => hash,
    hideFolder,
  });
  const all = sidebarFrame({});
  all.list([tree]);
  frame.sidebar.append(all.element, addPrompts({ environment() {}, machine() {} }));
  tree.update([...sessions], shown, [], undefined, folders);
  machineView(
    frame,
    "mac-studio",
    async (_, id) => ({ op: "done", message: `Ran ${id}` }),
    (title, drawn) => showView(title, drawn),
    () => {},
  ).update(ADDED);
  frame.standing(standing([...sessions]));
  return frame;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export type Contents = ReturnType<typeof content>;

/** Opens `resource` in a tab of `frame`, drawn by `mount`; the files opened from it hold `streams`. */
export function inWindow(
  frame: Shell,
  resource: Resource,
  label: string,
  mount: (pane: Shell, contents: Contents) => ContentView | undefined,
  streams: (name: string) => ByteChannel = fakeFileStreams(README),
): Contents {
  const contents: Contents = content(frame, {
    key: "story.window",
    label: (one) => (one.kind === "file" ? baseName(one.path) : label),
    selected() {},
    async mount(one, pane) {
      if (one.kind !== "file") return mount(pane, contents);
      const file = fileView(streams, one.path, () => contents.closePane());
      const from = describedBy(one);
      const back = element(
        "button",
        { type: "button", className: "winbar-back" },
        "Back to the session",
      );
      back.addEventListener("click", () => from && contents.back(pane.center, from));
      pane.winbar?.({ name: baseName(one.path), extra: from ? [back] : [] });
      pane.center.replaceChildren(file.element);
      pane.describes(false);
      return { close: () => file.close() };
    },
  });
  contents.replace(openResource(createLayout(), resource, { tab: "t1", pane: "p1" }));
  return contents;
}

/** A session's place in the window, before its screen has anything to say. */
export const SHOWN: Resource = { kind: "session", machine: "mac-studio", id: "s-wait" };
