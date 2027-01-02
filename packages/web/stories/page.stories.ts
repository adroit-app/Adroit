import type { SessionConfigOption } from "@adroit-app/chat-core";
import type { Meta, StoryContext, StoryObj } from "@storybook/web-components-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { ImportedRecord, Message } from "../src/correspondence.ts";
import { ConversationWatch } from "../src/digest.ts";
import { draftScreen } from "../src/draft.ts";
import type { MessageSource } from "../src/exchange-watch.ts";
import { FileClipboard } from "../src/file-clipboard.ts";
import type { EntryOperations } from "../src/file-operations.ts";
import { fileView } from "../src/file-view.ts";
import { useKeyFile } from "../src/keys.ts";
import { bindKeys } from "../src/page-keys.ts";
import { forgetPanel, keepPanel, keptPanel, place } from "../src/panel.ts";
import type { ProcessSource, SessionProcess } from "../src/processes.ts";
import type { AskProfiles, ProfileCatalog } from "../src/profiles.ts";
import { relayReview } from "../src/relay-review.ts";
import type { Proposal } from "../src/relays.ts";
import type { Policy } from "../src/requests.ts";
import { revealLabel } from "../src/row-menu.ts";
import { bindRowMenu } from "../src/row-menu-dom.ts";
import { sessionProvider } from "../src/session-mentions.ts";
import { sessionScreen } from "../src/session-screen.ts";
import type { Session } from "../src/sessions.ts";
import type { Configured } from "../src/settings.ts";
import type { AskSettings } from "../src/settings-fields.ts";
import { type SettingsPlace, settingsPlace, settingsScreen } from "../src/settings-page.ts";
import type { SitesAccess } from "../src/site/access.ts";
import type { AskPairing, Peer } from "../src/settings-pairing.ts";
import type { Shell } from "../src/shell.ts";
import "../src/settings-window.css";
import { profileSignIn } from "../src/sign-in.ts";
import { applyTheme, themeChoice } from "../src/theme.ts";
import { namedTheme } from "../src/themes.ts";
import type { Tree } from "../src/timeline.ts";
import { showView } from "../src/view-dialog.ts";
import { keptNotify } from "../src/window-settings.ts";
import {
  fakeConversation,
  fakeFileStreams,
  fakeFind,
  fakeWork,
  NOW,
  README,
  REPORTED,
  ROOT,
  SESSIONS,
} from "./machine.ts";
import { machinesHere } from "./machines.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Page" };
export default meta;

/** A new session's draft in its tab. */
function drafting(frame: Shell, parts: Parameters<typeof draftScreen>[1]): void {
  inWindow(frame, { kind: "draft", machine: "mac-studio", id: "draft" }, "New session", (pane) => {
    const draft = draftScreen(pane, parts);
    return { draft, unsent: () => draft.unsent(), close: () => draft.close() };
  });
}

function theme(context: StoryContext): "light" | "dark" {
  return context.globals.theme === "light" ? "light" : "dark";
}

export const Start: StoryObj = {
  render: () => {
    const frame = framed();
    drafting(frame, {
      machine: "mac-studio",
      agents: [
        { id: "claude", label: "Claude Code" },
        { id: "codex", label: "Codex" },
      ],
      cwd: SESSIONS[0]?.workspace ?? "/Users/me/src/next-Adroit",
      kept: async () => [{ id: "k1", title: "Lay the page out as Adroit's window" }],
      choose: async () => null,
      start: async () => undefined,
    });
    return frame.element;
  },
};

/** A start taken to another machine, whose agents and folders it then offers, with its prompt kept. */
export const StartOnAnotherMachine: StoryObj = {
  render: () => {
    const frame = framed();
    const on = (name: string, server: string, agents: string[], recent: string) => ({
      machine: name,
      server,
      agents: agents.map((id) => ({ id, label: id })),
      kept: async () => [],
      choose: async () => null,
      folders: {
        places: async () => ({ recent: [{ path: recent, agent: null }], home: null }),
        complete: async () => [],
      },
      start: async ({ cwd, agent }: { cwd: string; agent: string }) => {
        await new Promise((resolve) =>
          frame.element.addEventListener("fixture-started", resolve, { once: true }),
        );
        return `Asked ${name} to start ${agent} in ${cwd || "scratch"}`;
      },
    });
    const studio = on("mac-studio", "studio", ["claude", "codex"], "/Users/me/src/app");
    const offered = [
      { key: "studio", name: "mac-studio" },
      { key: "work", name: "Work · mac-studio" },
      { key: "build", name: "build box" },
      { key: "broken", name: "broken box" },
      { key: "travel", name: "travel", unavailable: "it did not answer" },
    ];
    drafting(frame, {
      ...studio,
      focus: false,
      cwd: "/Users/me/src/app",
      prompt: "Fix the login",
      machines: {
        key: "studio",
        list: () => offered,
        watch: () => () => {},
        moved: (key, folder) => {
          frame.element.dataset.moved = `${key}:${folder}`;
        },
        read: async (key) => {
          if (key === "studio") return studio;
          if (key === "work") return on("Work · mac-studio", "studio", ["claude"], "/work/app");
          if (key === "build") return on("build box", "build", ["codex", "pi"], "/srv/app");
          throw new Error("it went away");
        },
      },
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const field = <T extends HTMLElement>(name: string) => {
      const found = canvasElement.querySelector<T>(`.launch-form [aria-label="${name}"]`);
      if (!found) throw new Error(`no field ${name}`);
      return found;
    };
    const machine = field<HTMLSelectElement>("Machine");
    const agent = field<HTMLSelectElement>("Agent setup");
    const where = field<HTMLInputElement>("Starts in");
    const chat = canvasElement.querySelector("adroit-chat");
    if (!chat) throw new Error("no prompt");
    const moved = () => canvasElement.querySelector<HTMLElement>("[data-moved]")?.dataset.moved;
    const state = () => JSON.stringify(chat.controller?.state);

    expect([...machine.options].filter((one) => one.disabled).map((one) => one.value)).toEqual([
      "travel",
    ]);

    // Another environment of the machine has the same folders.
    await userEvent.selectOptions(machine, "work");
    await waitFor(() => expect(moved()).toBe("work:/Users/me/src/app"));
    expect(where.value).toBe("/Users/me/src/app");
    await userEvent.selectOptions(machine, "studio");
    await waitFor(() => expect(moved()).toMatch(/^studio:/));

    await userEvent.selectOptions(agent, "codex");
    await userEvent.selectOptions(machine, "build");
    await waitFor(() => expect(moved()).toBe("build:"));
    expect(where.value).toBe("");
    expect([...agent.options].map((one) => one.value)).toEqual(["codex", "pi"]);
    expect(chat.draft).toBe("Fix the login");
    where.focus();
    await waitFor(() => {
      const listed = canvasElement.querySelector(".launch-folders")?.textContent;
      expect(listed).toContain("/srv");
      expect(listed).not.toContain("/Users/me");
    });
    where.blur();

    // An agent picked stays so through a machine whose default it is.
    await userEvent.selectOptions(machine, "studio");
    await waitFor(() => expect(moved()).toMatch(/^studio:/));
    expect(agent.value).toBe("codex");
    await userEvent.selectOptions(machine, "build");
    await waitFor(() => expect(moved()).toBe("build:"));

    await userEvent.selectOptions(machine, "broken");
    await waitFor(() =>
      expect(canvasElement.querySelector(".launch-option-status")?.textContent).toContain(
        "It went away",
      ),
    );
    expect(machine.value).toBe("build");
    expect(agent.value).toBe("codex");

    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    await waitFor(() => expect(machine.disabled).toBe(true));
    canvasElement.firstElementChild?.dispatchEvent(new Event("fixture-started"));
    await waitFor(() => expect(state()).toContain("Asked build box to start codex in scratch"));
    expect(machine.disabled).toBe(false);
  },
};

/** Another session named in a first prompt, by the code the list after `#` writes. */
export const StartNamingSession: StoryObj = {
  render: () => {
    const frame = framed();
    drafting(frame, {
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: SESSIONS[0]?.workspace ?? "",
      kept: async () => [],
      completions: () => [
        sessionProvider(
          () => SESSIONS,
          () => undefined,
        ),
      ],
      choose: async () => null,
      start: async () => undefined,
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const code = SESSIONS.find((one) => one.running && one.code)?.code ?? "";
    const chat = await waitFor(() => {
      const found = canvasElement.querySelector("adroit-chat");
      if (!found?.shadowRoot?.querySelector("textarea")) throw new Error("no prompt yet");
      return found;
    });
    const prompt = chat.shadowRoot?.querySelector("textarea");
    if (!prompt) return;
    await userEvent.type(prompt, `Go on from #${code.slice(0, 2)}`);
    await waitFor(() => {
      const listed = chat.shadowRoot?.querySelector(".commands .command.session");
      expect(listed?.textContent).toContain(code);
    });
  },
};

/** A start whose model is picked beside the prompt, where a session's is. */
export const StartSettings: StoryObj = {
  render: () => {
    const frame = framed();
    const select = (configId: string, name: string, category: string, values: string[]) => ({
      configId,
      name,
      category,
      type: "select",
      currentValue: values[0],
      options: values.map((value) => ({ value, name: value })),
    });
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      kept: async () => [],
      options: async (_agent, cwd) => ({
        cwd,
        options: {
          configOptions: [
            select("model", "Model", "model", ["Opus", "Sonnet"]),
            select("effort", "Effort", "thought_level", ["High", "Low"]),
            select("mode", "Mode", "mode", ["Ask first", "Plan"]),
          ],
        },
      }),
      choose: async () => null,
      start: async ({ configOptions }) => `Asked to start with ${JSON.stringify(configOptions)}`,
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    if (!chat) throw new Error("no chat to pick in");
    const pick = (id: string) =>
      chat.renderRoot.querySelector(`.composer-pick[data-config-id="${id}"]`);
    await waitFor(() => {
      for (const id of ["model", "effort", "mode"]) expect(pick(id)).toBeTruthy();
    });
    expect(canvasElement.querySelector('.launch-form [aria-label="Model"]')).toBeNull();
    pick("model")?.querySelector("button")?.click();
    await waitFor(() => expect(pick("model")?.querySelector('[role="option"]')).toBeTruthy());
    const sonnet = [
      ...(pick("model")?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
    ].find((one) => one.textContent?.includes("Sonnet"));
    sonnet?.click();
    await waitFor(() => expect(pick("model")?.textContent).toContain("Sonnet"));
    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    await waitFor(() =>
      expect(JSON.stringify(chat.controller?.state)).toContain(
        JSON.stringify(JSON.stringify([{ configId: "model", type: "id", value: "Sonnet" }])).slice(
          1,
          -1,
        ),
      ),
    );
  },
};

/** A start whose settings are picked from those last known while the agent still reports them. */
export const StartKnownSettings: StoryObj = {
  render: () => {
    const frame = framed();
    const model = (currentValue: string, values: string[]): SessionConfigOption => ({
      configId: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue,
      options: values.map((value) => ({ value, name: value })),
    });
    const reports: string[][] = [
      ["Opus", "Sonnet", "Haiku"],
      ["Opus", "Haiku"],
    ];
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      kept: async () => [],
      knownOptions: () => [model("Opus", ["Opus", "Sonnet"])],
      options: async (_agent, cwd) => {
        await new Promise((resolve) =>
          frame.element.addEventListener("fixture-reported", resolve, { once: true }),
        );
        return { cwd, options: { configOptions: [model("Haiku", reports.shift() ?? [])] } };
      },
      choose: async () => null,
      start: async ({ configOptions }) => `Asked to start with ${JSON.stringify(configOptions)}`,
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    const agent = canvasElement.querySelector<HTMLSelectElement>('[aria-label="Agent setup"]');
    const status = canvasElement.querySelector(".launch-option-status");
    if (!chat || !agent || !status) throw new Error("no draft to pick in");
    const report = () =>
      canvasElement.firstElementChild?.dispatchEvent(new Event("fixture-reported"));
    const picker = () => chat.renderRoot.querySelector('.composer-pick[data-config-id="model"]');
    const shown = () => picker()?.querySelector("button")?.textContent ?? "";
    const menu = () => picker()?.querySelector('[role="option"]');
    const state = () => JSON.stringify(chat.controller?.state);

    await waitFor(() => expect(shown()).toContain("Opus"));
    expect(status.textContent).toBe("");
    chat.controller?.setConfigOption("model", "Sonnet");
    await waitFor(() => expect(shown()).toContain("Sonnet"));
    picker()?.querySelector("button")?.click();
    await waitFor(() => expect(menu()).toBeTruthy());
    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    expect(state()).not.toContain("Asked to start with");
    report();
    await waitFor(() => expect(state()).toContain("Asked to start with"));
    expect(state()).toContain("Sonnet");
    expect(menu()).toBeTruthy();
    expect(shown()).toContain("Sonnet");

    agent.dispatchEvent(new Event("change"));
    await waitFor(() => expect(shown()).toContain("Opus"));
    chat.controller?.setConfigOption("model", "Sonnet");
    await waitFor(() => expect(shown()).toContain("Sonnet"));
    chat.controller?.send([{ type: "text", text: "Fix the logout" }]);
    report();
    await waitFor(() => expect(state()).toContain("What was picked for Model could not be kept"));
    expect(shown()).toContain("Haiku");
  },
};

/** A start on the agent the machine's settings make the default, which is not the first. */
export const StartDefaultAgent: StoryObj = {
  render: () => {
    const frame = framed();
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [
        { id: "claude", label: "Claude Code" },
        { id: "codex", label: "Codex" },
      ],
      agent: "codex",
      cwd: "/Users/me/src/next-Adroit",
      kept: async (agent) => [{ id: "kept", title: `Kept by ${agent}` }],
      choose: async () => null,
      start: async ({ agent }) => `Asked to start ${agent}`,
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    const agent = canvasElement.querySelector<HTMLSelectElement>('[aria-label="Agent setup"]');
    if (!chat || !agent) throw new Error("no draft to start");
    expect(agent.value).toBe("codex");
    await waitFor(() =>
      expect(canvasElement.querySelector('[aria-label="Continues"]')?.textContent).toContain(
        "Kept by codex",
      ),
    );
    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    await waitFor(() =>
      expect(JSON.stringify(chat.controller?.state)).toContain("Asked to start codex"),
    );
  },
};

export const WorktreeStart: StoryObj = {
  render: () => {
    const frame = framed();
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      worktree: "pr-12",
      from: { kind: "reference", remote: "origin", reference: "refs/pull/12/head" },
      kept: async () => [],
      choose: async () => null,
      start: async () => undefined,
    });
    return frame.element;
  },
};

export const IssueStart: StoryObj = {
  render: () => {
    const frame = framed();
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      worktree: "issue-7",
      prompt: "Resolve #7: Login token expires early\n\nhttps://github.com/o/r/issues/7",
      kept: async () => [],
      choose: async () => null,
      start: async () => undefined,
    });
    return frame.element;
  },
  play: async (context) => {
    const draft = context.canvasElement.querySelector("adroit-chat")?.draft;
    if (!draft?.startsWith("Resolve #7: Login token expires early"))
      throw new Error(`the prompt reads ${draft}`);
  },
};

const FORGOTTEN = "/Users/me/src/arto";
const hideFolder = fn<(path: string) => void>();

/** A start whose agent is signed out, beside a project whose sessions were all forgotten. */
export const SignedOutStart: StoryObj = {
  render: () => {
    const frame = framed({
      folders: [{ path: FORGOTTEN, workspace: FORGOTTEN, agent: "claude", started: 1 }],
      hideFolder,
    });
    bindRowMenu(frame.sidebar, { run() {} });
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      prompt: "Fix the login",
      kept: async () => [],
      choose: async () => null,
      signIn: (agent) =>
        profileSignIn(
          async () => ({ op: "refused", reason: "nothing to sign in to" }),
          agent,
          async () => {},
          () => {},
        ),
      start: async () => ({ signIn: "Claude Code is not signed in" }),
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    if (!chat) throw new Error("no chat to send from");
    await waitFor(() => expect(chat.controller).toBeTruthy());
    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    await waitFor(() => expect(chat.controller?.state.signIn).toBeTruthy());
    canvasElement
      .querySelector<HTMLElement>(`[data-key="workspace:${CSS.escape(FORGOTTEN)}"] [title="More"]`)
      ?.click();
    const menu = document.querySelector<HTMLElement>(".context-menu");
    if (!menu) throw new Error("the project's row shows no menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Remove from the tree" }));
    expect(hideFolder.mock.calls).toEqual([[FORGOTTEN]]);
  },
};

/** A draft whose sign-in is finished in its terminal: the card goes without a press of Continue. */
export const SignedInFromTerminal: StoryObj = {
  render: () => {
    const frame = framed();
    let signedIn = false;
    const listeners = new Set<() => void>();
    drafting(frame, {
      focus: false,
      machine: "mac-studio",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/Users/me/src/next-Adroit",
      prompt: "Fix the login",
      kept: async () => [],
      choose: async () => null,
      signIn: (agent) =>
        profileSignIn(
          async (request) => {
            if (request.op === "list")
              return {
                op: "listed",
                catalog: {
                  revision: "c",
                  default_profile: null,
                  profiles: [
                    { id: "claude", label: "Claude Code", definition: {}, revision: "r1" },
                  ],
                },
              };
            if (request.op === "login")
              return {
                op: "login",
                terminal: { id: "t1", cwd: null, title: null, rows: 24, cols: 80, running: true },
              };
            return {
              op: "status",
              profile: "claude",
              status: signedIn ? "signedIn" : "signedOut",
            };
          },
          agent,
          () =>
            new Promise((over) => {
              addEventListener(
                "fixture-signed-in",
                () => {
                  signedIn = true;
                  over();
                  for (const told of listeners) told();
                },
                { once: true },
              );
            }),
          () => {},
          undefined,
          listeners,
        ),
      start: async () => ({ signIn: "Claude Code is not signed in" }),
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    if (!chat) throw new Error("no chat to send from");
    await waitFor(() => expect(chat.controller).toBeTruthy());
    chat.controller?.send([{ type: "text", text: "Fix the login" }]);
    const card = () => chat.shadowRoot?.querySelector(".signin");
    await waitFor(() => expect(card()).toBeTruthy());
    card()?.querySelector<HTMLButtonElement>("button")?.click();
    await waitFor(() => expect(card()?.textContent).toContain("Continue"));
    dispatchEvent(new Event("fixture-signed-in"));
    await waitFor(() => expect(chat.shadowRoot?.textContent).toContain("Send again?"));
    expect(card()).toBeFalsy();
  },
};

/** A session's agent that runs a shell and a server, either of which can be stopped. */
function fakeProcesses(): ProcessSource {
  let running: SessionProcess[] = [
    {
      pid: 102,
      started: Math.floor(Date.now() / 1000) - 1500,
      name: "zsh",
      command: "/bin/zsh -l",
      memory: 6_291_456,
      parent: 90,
    },
    {
      pid: 104,
      started: Math.floor(Date.now() / 1000) - 900,
      name: "node",
      command: "node node_modules/.bin/vite --port 5173",
      memory: 52_428_800,
      parent: 90,
    },
  ];
  return {
    list: async () => running,
    stop: async (one) => {
      running = running.filter((each) => each.pid !== one.pid);
    },
    details: async () => ({ folder: "/Users/me/src/app", ports: [5173] }),
    address: (port) => `http://localhost:${port}`,
  };
}

/** A session shown, with `tab` chosen in the details. */
function session(
  tab:
    | "overview"
    | "activity"
    | "files"
    | "changes"
    | "github"
    | "messages"
    | "imported"
    | "timeline",
  context: StoryContext,
  open?: string,
  narrow = false,
  stopped = false,
  title?: string,
  extra: Partial<Session> = {},
  more: Parameters<typeof fakeConversation>[0] = [],
  asks = false,
  relatives: Array<Partial<Session>> = [],
) {
  const [first] = SESSIONS;
  if (first === undefined) throw new Error("no session to show");
  const displayed: Session = {
    ...first,
    ...(stopped ? { running: false, waiting: false, state: "stopped" as const } : {}),
    ...(title === undefined ? {} : { title }),
    ...extra,
  };
  const listed: Session[] = [
    ...SESSIONS.map((one) => (one.id === displayed.id ? displayed : one)),
    ...relatives.map((one) => ({ ...first, waiting: false, id: `s-${one.code}`, ...one })),
  ];
  const frame = framed({ shown: displayed.id, sessions: listed });
  FRAMES.set(frame.element, frame);
  if (narrow) {
    frame.toggle("sidebar", false, false);
    frame.toggle("details", false, false);
  }
  const chat = document.createElement("adroit-chat");
  chat.theme = theme(context);
  const watched = new ConversationWatch((run) => queueMicrotask(run));
  watched.follow(chat);
  chat.connection = fakeConversation([...(tab === "overview" ? REPORTED : []), ...more], asks);
  inWindow(frame, SHOWN, displayed.title ?? "Session", (pane, contents) => {
    const screen = sessionScreen(pane, "mac-studio", {
      session: displayed,
      conversation: (seen) => watched.subscribe(seen),
      processes: stopped ? undefined : fakeProcesses(),
      messages:
        tab === "messages" || tab === "imported" ? messagesExample(tab === "imported") : undefined,
      peer: (code) =>
        code === "m4h2" ? { name: "Adroit Chat: scroll to a row", go() {} } : undefined,
      family: { sessions: () => listed, go() {}, setParent: async () => {} },
      timeline:
        tab === "timeline" || (tab === "overview" && extra.state === undefined)
          ? async () => timelineExample()
          : undefined,
      chat,
      work: fakeWork,
      find: fakeFind,
      createEntry: async (folder, name, directory) => ({
        op: "created",
        path: `${folder}/${name}`,
        directory,
      }),
      operateEntries: fakeOperations(),
      startIn: { session() {}, terminal() {} },
      reveal: {
        label: (directory) => revealLabel(navigator.userAgent, directory),
        show() {},
      },
      openFile: (path, closed) => fileView(fakeFileStreams(README), path, closed),
      showFile: (path, where) =>
        contents.open({ kind: "file", machine: SHOWN.machine, path, from: displayed.id }, where),
      run: async (_, __, id, argument) => ({
        op: "done",
        view: { as: "markdown", markdown: `**${id}** ${JSON.stringify(argument)}` },
      }),
      show: (title, drawn, start) =>
        showView(title, drawn, start && { label: "Start a session on it", act() {} }),
      rename: async (title) => {
        screen.update({ ...displayed, title });
      },
      sleep: () => screen.update({ ...displayed, running: false, state: "sleeping" }),
      shut: async () => {
        screen.update({ ...displayed, running: false, waiting: false, state: "stopped" });
      },
      forget: stopped ? () => {} : undefined,
      resume: async (values) => {
        frame.element.dataset.resumedWith = JSON.stringify(values);
        screen.update({ ...displayed, running: true });
      },
    });
    choose(pane.details, tab, open);
    return {
      session: screen,
      close: () => screen.close(),
      focus: () => chat.focusInput(),
      active: (on, described = on) => screen.active?.(described),
    };
  });
  return frame.element;
}

/** Chooses `tab` in a session's `details`, and opens the file `open` of it. */
function choose(details: HTMLElement, tab: string, open?: string): void {
  // These have a tab only once something of theirs is read.
  const late: Record<string, string> = {
    messages: "Messages",
    imported: "Messages",
    timeline: "Timeline",
  };
  const title = late[tab];
  if (title !== undefined)
    void waitFor(() => {
      const found = details.querySelector<HTMLButtonElement>(`[title="${title}"]`);
      if (!found) throw new Error(`no ${tab} yet`);
      found.click();
    });
  else
    details
      .querySelector<HTMLButtonElement>(
        `.panel-tab[title="${tab[0]?.toUpperCase()}${tab.slice(1)}"]`,
      )
      ?.click();
  if (open !== undefined)
    void waitFor(() => {
      const row = [...details.querySelectorAll<HTMLButtonElement>(".files .list-row.file")].find(
        (one) => one.querySelector(".list-row-name")?.textContent === open,
      );
      if (!row) throw new Error(`no ${open} yet`);
      row.click();
    });
}

/** What the files' menu does, on a machine that agrees to all of it. */
function fakeOperations(): EntryOperations {
  return {
    machine: "mac-studio",
    called: (machine) => machine,
    clipboard: new FileClipboard(async () => {}),
    transfer: async ({ paths }, folder) => ({
      op: "transferred",
      paths: paths.map((path) => `${folder}/${path.slice(path.lastIndexOf("/") + 1)}`),
      skipped: [],
    }),
    trash: async (paths) => ({ op: "trashed", paths }),
  };
}

// The page each session story drew, by its element, for a story that binds the keys.
const FRAMES = new WeakMap<HTMLElement, Shell>();

let unbind: AbortController | undefined;
const asked: string[] = [];
export const SessionByKeys: StoryObj = {
  render: (_, context) => {
    const drawn = session("overview", context);
    const frame = FRAMES.get(drawn);
    if (!frame) throw new Error("no page to bind the keys to");
    unbind = new AbortController();
    asked.length = 0;
    bindKeys(frame, {
      waiting() {},
      signal: unbind.signal,
      terminal: (command, row) =>
        asked.push(`${command.join(" ") || "shell"} ${JSON.stringify(row)}`),
      stop: (row) => asked.push(`stop ${JSON.stringify(row)}`),
    });
    return drawn;
  },
  beforeEach: () => () => unbind?.abort(),
  play: async ({ canvasElement }) => {
    const app = canvasElement.querySelector<HTMLElement>(".app");
    const press = (key: string, held: KeyboardEventInit = {}) =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }),
      );
    const mod = /Mac/.test(navigator.userAgent)
      ? { metaKey: true }
      : { ctrlKey: true, shiftKey: true };
    press("b", mod);
    if (!app?.classList.contains("no-sidebar")) throw new Error("the tree was not put away");
    press("b", mod);
    if (app.classList.contains("no-sidebar")) throw new Error("the tree was not shown again");
    press("d", mod);
    if (!app.classList.contains("no-details")) throw new Error("the details were not put away");
    press("d", mod);
    if (app.classList.contains("no-details")) throw new Error("the details were not shown");
    canvasElement.querySelector<HTMLElement>(".details-panel .panel-tab")?.focus();
    press("2");
    const chosen = canvasElement.querySelector(".panel-tab.active")?.getAttribute("title");
    const second = canvasElement
      .querySelectorAll(".panel-tabs > .panel-tab")[1]
      ?.getAttribute("title");
    if (chosen !== second) throw new Error(`the details show ${chosen}, not ${second}`);
    const row = canvasElement.querySelector<HTMLElement>('.sidebar [data-key="session:s-wait"]');
    if (!row) throw new Error("no row for the session");
    row.focus();
    press("q", { ctrlKey: true });
    press("C", { shiftKey: true });
    press("t", mod);
    press("/");
    if (!document.activeElement?.classList.contains("filter-field-input"))
      throw new Error("the filter did not take the keys");
    const said = asked.join(" | ");
    if (
      said !==
      'stop {"session":"s-wait","conversation":"k7f3"} | shell {"session":"s-wait","conversation":"k7f3"}'
    )
      throw new Error(`the keys asked for ${said}`);
  },
};

/** A part of the details' shown tab, once `ready` finds in it what it looks for. */
function partOf<T>(
  canvas: HTMLElement,
  component: string,
  ready: (part: HTMLElement) => T | undefined | null | false,
): Promise<T> {
  return waitFor(() => {
    const part = canvas.querySelector<HTMLElement>(
      `.details-scroll:not([hidden]) .details-part[data-component="${component}"]`,
    );
    const found = part && ready(part);
    if (!found) throw new Error(`${component} is not there yet: ${part?.textContent}`);
    return found;
  });
}
const titlesIn = (part: HTMLElement) =>
  [...part.querySelectorAll(".detail-title")].map((one) => one.textContent);

/** What a session does now, how far it is, what it changed, what runs and where it leads, with nothing empty between. */
export const SessionWithOverview: StoryObj = {
  render: (_, context) => session("overview", context),
  play: async ({ canvasElement }) => {
    await partOf(
      canvasElement,
      "status",
      (part) => part.textContent?.includes("Branchfix-login") && part.textContent.includes("Opus"),
    );
    const plan = await partOf(canvasElement, "timeline", (part) =>
      part.querySelector<HTMLElement>('.timeline-tree[data-id="goal"]'),
    );
    expect(plan.querySelector(".timeline-heading")?.textContent).toContain("1 of 4");
    expect(plan.textContent).toContain("Verify a server restart");
    const changed = await partOf(
      canvasElement,
      "changed",
      (part) => titlesIn(part).length > 0 && part,
    );
    expect(changed.querySelector(".details-part-head")?.textContent).toContain("5 files");
    expect(changed.querySelector(".details-part-tally")?.textContent).toBe("+103−55");
    changed.querySelector<HTMLElement>(".detail-row")?.click();
    await partOf(canvasElement, "changed", (part) => part.querySelector(".detail-open pre.diff"));
    await partOf(canvasElement, "links", (part) =>
      titlesIn(part).includes("github.com/EdenEast/nightfox.nvim"),
    );
  },
};

/** A session that manages others, and answers to one itself. */
export const SessionWithFamily: StoryObj = {
  render: (_, context) => {
    const parent = { code: "k7f3", present: true };
    return session(
      "overview",
      context,
      undefined,
      false,
      false,
      undefined,
      { parent: { code: "top1", present: true } },
      [],
      false,
      [
        { code: "top1", title: "Carry the release through", state: "working" },
        { code: "ch1a", title: "Name the tabs anew", state: "working", parent },
        { code: "ch2b", title: "Draw a row's place", state: "waiting", waiting: true, parent },
        { code: "ch3c", title: "Write the notes", state: "idle", ending: "finished", parent },
      ],
    );
  },
  play: async ({ canvasElement }) => {
    const family = await partOf(canvasElement, "status", (part) =>
      part.querySelector<HTMLElement>(".session-family"),
    );
    expect(family.textContent).toContain("Carry the release through");
    expect(family.textContent).toContain("Children3");
    const tree = [...canvasElement.querySelectorAll<HTMLElement>(".sidebar .list-row")];
    const top = tree.find((row) => row.dataset.conversation === "top1");
    const under = tree[tree.indexOf(top ?? family) + 1];
    expect(under?.textContent).toContain("Children");
    expect(under?.ariaExpanded).toBe("false");
    under?.click();
    await waitFor(() =>
      expect(canvasElement.querySelector(".sidebar .list-row.session.shown")).not.toBeNull(),
    );
    expect(canvasElement.querySelector(".sidebar-inbox")?.textContent ?? "").not.toContain(
      "Draw a row's place",
    );
  },
};

/** What the session waits on the user for comes first, and leads to where it is answered. */
export const SessionThatAsks: StoryObj = {
  render: (_, context) =>
    session(
      "overview",
      context,
      undefined,
      false,
      false,
      "Fix the expired login token",
      {},
      [],
      true,
    ),
  play: async ({ canvasElement }) => {
    const ask = await partOf(canvasElement, "status", (part) =>
      part.querySelector<HTMLElement>(".session-status-ask"),
    );
    expect(ask.textContent).toContain("Asks for your permission");
    expect(ask.textContent).toContain("git push origin fix-login");
    if (!ask.querySelector("button")) throw new Error("nothing leads to where it is answered");
  },
};

/** With nothing to tell, the overview is the status alone and no tab stands empty. */
export const SessionWithLittleToTell: StoryObj = {
  render: (_, context) =>
    session("files", context, undefined, false, false, "Ready", { state: "idle", waiting: false }),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('.panel-tab[title="Overview"]')?.click();
    await partOf(canvasElement, "status", (part) => part.textContent?.includes("Idle"));
    const tabs = [...canvasElement.querySelectorAll(".panel-tab")].map((one) =>
      one.getAttribute("title"),
    );
    expect(tabs).not.toContain("Timeline");
    expect(tabs).not.toContain("Messages");
    expect(canvasElement.querySelector('.details-part[data-component="timeline"]')).toBeNull();
  },
};

/** A session's prompts and links stand in its details, and lead into its conversation. */
export const SessionWithConversationLists: StoryObj = {
  render: (_, context) => session("overview", context),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('.panel-tab[title="Chat"]')?.click();
    const listed = (component: string) =>
      [
        ...canvasElement.querySelectorAll(
          `.details-scroll:not([hidden]) .details-part[data-component="${component}"] .detail-title`,
        ),
      ].map((one) => one.textContent);
    await waitFor(() => {
      if (listed("links").join() !== "github.com/EdenEast/nightfox.nvim")
        throw new Error(`the links are ${listed("links").join()}`);
    });
    const prompt = listed("prompts")[0] ?? "";
    if (!prompt.startsWith("The page looks nothing like Adroit"))
      throw new Error(`the prompt is ${prompt}`);
    const chat = canvasElement.querySelector("adroit-chat");
    if (!chat) throw new Error("no conversation");
    chat.draft = "Also this";
    canvasElement.querySelector<HTMLElement>('[title="Edit and send again"]')?.click();
    if (!chat.draft.startsWith("Also this\n\nThe page looks nothing"))
      throw new Error(`the composer holds ${chat.draft}`);
  },
};
export const SessionWithActivity: StoryObj = {
  render: (_, context) => session("activity", context),
  play: async (context) => {
    const canvas = context.canvasElement;
    const listed = () =>
      [...canvas.querySelectorAll('[aria-label="Other processes"] .detail-title')]
        .map((one) => one.textContent)
        .join();
    const until = async (done: () => boolean) => {
      for (let attempt = 0; attempt < 200 && !done(); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    await until(() => listed() !== "");
    const shell = "/bin/zsh -l";
    const server = "node node_modules/.bin/vite --port 5173";
    if (listed() !== `${shell},${server}`) throw new Error(`listed ${listed()}`);
    const stop = canvas.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Other processes"] [title="Stop"]',
    )[1];
    if (!stop) throw new Error("no Stop for node");
    stop.click();
    await until(() => listed() === shell);
    if (listed() !== shell) throw new Error(`still listed ${listed()}`);
  },
};
export const NamedSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, false, "Fix the expired login token"),
};
export const IdleSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, false, "Ready for the next turn", {
      state: "idle",
      waiting: false,
    }),
};
export const BackgroundSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, false, "Waiting on a background build", {
      state: "idle",
      waiting: false,
      background: true,
    }),
};
export const SleepingSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, true, "Ready to wake on the next prompt", {
      state: "sleeping",
      waiting: false,
    }),
};
export const UnreadSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, false, "Finished the login fix", {
      state: "idle",
      waiting: false,
      unread: true,
      completed: 8,
      ending: "finished",
    }),
};
export const InterruptedSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, true, "Continue the interrupted task", {
      state: "suspended",
    }),
};
export const FailedSession: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, false, false, "The last turn failed", {
      state: "failed",
      waiting: false,
    }),
};
export const StoppedSession: StoryObj = {
  render: (_, context) => session("overview", context, undefined, false, true),
};
export const SessionInANamedTheme: StoryObj = {
  beforeEach: () => {
    localStorage.setItem("adroit.themes", JSON.stringify({ dark: "TokyoNight", light: "Dawnfox" }));
    return () => {
      localStorage.removeItem("adroit.themes");
      applyTheme(themeChoice(document.documentElement.dataset.theme ?? null));
    };
  },
  render: (_, context) => {
    applyTheme(themeChoice(String(context.globals.theme)));
    return session("overview", context);
  },
  play: async (context) => {
    const kind = context.globals.theme === "light" ? "light" : "dark";
    const theme = namedTheme(kind === "light" ? "Dawnfox" : "TokyoNight");
    if (theme === undefined) throw new Error("the theme is not offered");
    const panel = (element: Element) =>
      getComputedStyle(element).getPropertyValue("--panel").trim();
    if (panel(document.documentElement) !== theme.background)
      throw new Error(`the page is drawn on ${panel(document.documentElement)}`);
    const chat = context.canvasElement.querySelector("adroit-chat");
    if (chat === null) throw new Error("no conversation");
    if (panel(chat) !== theme.background)
      throw new Error(`the conversation is drawn on ${panel(chat)}`);
  },
};
export const SessionWithFiles: StoryObj = { render: (_, context) => session("files", context) };
export const SessionWithChanges: StoryObj = { render: (_, context) => session("changes", context) };
export const SessionWithGitHub: StoryObj = {
  render: (_, context) => session("github", context),
  play: async ({ canvasElement }) => {
    const tab = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLButtonElement>('.panel-tab[title="GitHub"]');
      if (!found) throw new Error("no tab of what GitHub adds");
      return found;
    });
    tab.click();
    const body = canvasElement.querySelector(".details-scroll:not([hidden])");
    const heads = [...(body?.querySelectorAll(".details-part-title") ?? [])].map(
      (one) => one.textContent,
    );
    if (
      heads.join() !== "This branch,Pull requests,Issues" ||
      !body?.textContent?.includes("#12 Fix the login") ||
      !body.textContent.includes("#7 The tree forgets what was folded")
    )
      throw new Error(`the tab shows ${heads.join()}: ${body?.textContent}`);
  },
};
export const SessionWithAFileOpen: StoryObj = {
  render: (_, context) => session("files", context, "README.md"),
};

/** On a phone: the content alone, the sides put away. */
export const NarrowSession: StoryObj = {
  render: (_, context) => session("files", context, undefined, true),
};

/** On a phone, a stopped session: what continues it, in the composer's place. */
export const NarrowStoppedSession: StoryObj = {
  render: (_, context) => session("overview", context, undefined, true, true),
};

/** On a phone, the tree drawn over the content. */
export const NarrowTree: StoryObj = {
  render: (_, context) => {
    const frame = session("files", context, undefined, true);
    frame.querySelector<HTMLButtonElement>(".pane-toggle")?.click();
    return frame;
  },
};

/** On a phone, the sessions as a list over the content: the bar keeps to one line. */
export const NarrowTreeAsAList: StoryObj = {
  render: (_, context) => {
    const frame = session("files", context, undefined, true);
    frame.querySelector<HTMLButtonElement>(".pane-toggle")?.click();
    frame.querySelector<HTMLButtonElement>('[aria-label="Show as a list"]')?.click();
    return frame;
  },
};

/** The machine answering for its extensions' settings. */
const ASK_SETTINGS: AskSettings = async (request) =>
  request.op === "machine"
    ? {
        op: "machine",
        settings: {
          keep_awake: true,
          scratch_dir: "",
          picker: { ghq: true, roots: ["~/src", "~/work"] },
          shell: { command: [], env: {} },
          neovim: { command: [], env: {} },
          serve_page: true,
          announce: true,
          delegation: { enabled: true, requests: true },
        },
      }
    : request.op === "set_machine" && request.change.key === "scratch_dir"
      ? {
          op: "refused",
          reason: `scratch_dir: ${request.change.value} is not an absolute path or a path under ~/`,
        }
      : request.op === "list"
        ? {
            op: "listed",
            extensions: [
              {
                id: "adroit.resources",
                settings: [
                  { key: "every", title: "Seconds between readings", type: "number", value: 5 },
                  { key: "unit", title: "Unit", type: "choice", of: ["GB", "GiB"], value: "GB" },
                ],
              },
              {
                id: "adroit.github",
                settings: [],
                sections: [
                  { id: "branch", title: "This branch" },
                  { id: "pulls", title: "Pull requests" },
                ],
              },
              {
                id: "example.disk",
                sections: [{ id: "folders", title: "Largest folders" }],
                settings: [
                  { key: "hidden", title: "Count hidden folders", type: "boolean", value: true },
                ],
              },
            ],
          }
        : request.op === "themes"
          ? {
              op: "themes",
              folder: "~/.config/adroit/themes",
              themes: [
                { name: "Midnight Mine", text: OWN_THEME },
                { name: "Half done", text: "background = #101010\n" },
              ],
            }
          : { op: "set" };

/** A dark theme of one's own, as a themes folder would hold it. */
const OWN_THEME = [
  ...[
    "#1b1d2b",
    "#e06c75",
    "#98c379",
    "#e5c07b",
    "#61afef",
    "#c678dd",
    "#56b6c2",
    "#c8ccd4",
    "#3b3f51",
    "#ef8189",
    "#a9d18e",
    "#f0cc8f",
    "#7cc0f5",
    "#d499e6",
    "#6cc7d1",
    "#e6e9ef",
  ].map((colour, at) => `palette = ${at}=${colour}`),
  "background = #14161f",
  "foreground = #c8ccd4",
].join("\n");

/** The frame of the desktop app's settings, which open in a window of their own. */
function settingsWindow(): Shell {
  const frame = framed();
  frame.element.classList.add("settings-window");
  return frame;
}

function settings(
  place: SettingsPlace,
  more: Partial<Parameters<typeof settingsScreen>[2]> = {},
  frame = framed(),
) {
  settingsScreen(frame, place, { machine: "mac-studio", ask: ASK_SETTINGS, ...more });
  return frame.element;
}

export const SettingsDetailsPanel: StoryObj = {
  render: () => {
    forgetPanel();
    return settings("details");
  },
  play: async ({ canvasElement }) => {
    const find = <T extends HTMLElement>(key: string) => {
      const found = canvasElement.querySelector<T>(`[data-key="${key}"]`);
      if (!found) throw new Error(`no ${key}`);
      return found;
    };
    const mouse = (target: Element, type: string, x: number, y: number) =>
      target.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 0,
        }),
      );
    try {
      if (!find<HTMLButtonElement>("restore").disabled)
        throw new Error("Adroit's own layout can be restored");
      const foot = canvasElement.querySelector('.dl-area[data-slot="foot"]');
      if (!foot) throw new Error("no foot in the picture");
      mouse(find("card-images"), "mousedown", 10, 10);
      mouse(foot, "mousemove", 40, 40);
      if (!document.querySelector(".dl-ghost")) throw new Error("no ghost follows the pointer");
      mouse(canvasElement.querySelector('.dl-area[data-slot="foot"]') ?? foot, "mousemove", 42, 42);
      mouse(canvasElement.querySelector(".dl-pane") ?? foot, "mouseup", 42, 42);
      if (
        [...keptPanel().foot.map((one) => one.component)].sort().join() !== "images,machine,usage"
      )
        throw new Error(`the foot holds ${JSON.stringify(keptPanel().foot)}`);
      if (canvasElement.querySelector(".dl-options .dl-box-title")?.textContent !== "Images")
        throw new Error("the component dropped is not the one chosen");
      find("tab-add").click();
      const name = find<HTMLInputElement>("tab-name");
      name.value = "Code";
      name.dispatchEvent(new Event("change"));
      const before = JSON.stringify(keptPanel());
      const files = find("card-files");
      files.focus();
      files.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      if (JSON.stringify(keptPanel()) !== before)
        throw new Error("going to Files changed the layout");
      if (canvasElement.querySelector(".dl-options .dl-box-title")?.textContent !== "Files")
        throw new Error("the component gone to is not the one chosen");
      const also = find<HTMLSelectElement>("also-in");
      also.value = String(keptPanel().tabs.length - 1);
      also.dispatchEvent(new Event("change"));
      if (!find("card-files").textContent?.includes("2 tabs"))
        throw new Error(`the card says ${find("card-files").textContent}`);
      const tabs = keptPanel().tabs;
      const last = tabs[tabs.length - 1];
      if (last?.title !== "Code" || last.components[0]?.component !== "files")
        throw new Error(`the new tab is ${JSON.stringify(last)}`);
      find("card-usage").click();
      find("option-show-session").click();
      if (
        keptPanel()
          .foot.find((one) => one.component === "usage")
          ?.shows?.join() !== "context,week"
      )
        throw new Error(`the foot is ${JSON.stringify(keptPanel().foot)}`);
      find<HTMLButtonElement>("restore").click();
      if (localStorage.getItem("adroit.panel") !== null)
        throw new Error("Adroit's layout was not put back");
    } finally {
      forgetPanel();
    }
  },
};
export const SettingsTerminalFont: StoryObj = {
  render: () => {
    localStorage.removeItem("adroit.font");
    return settings("console");
  },
  play: async ({ canvasElement }) => {
    const field = (name: string) => {
      const input = canvasElement.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (!input) throw new Error(`no ${name}`);
      return input;
    };
    const root = document.documentElement.style;
    try {
      field("terminal-font").value = "Menlo";
      field("terminal-font").dispatchEvent(new Event("change"));
      field("terminal-font-size").value = "40";
      field("terminal-font-size").dispatchEvent(new Event("change"));
      if (field("terminal-font-size").value !== "24")
        throw new Error(`the size is ${field("terminal-font-size").value}`);
      if (root.getPropertyValue("--terminal-font") !== '"Menlo", "Adroit Terminal"')
        throw new Error(`the terminals take ${root.getPropertyValue("--terminal-font")}`);
      field("terminal-font").value = "";
      field("terminal-font").dispatchEvent(new Event("change"));
      if (root.getPropertyValue("--terminal-font") !== "")
        throw new Error("Adroit's own font was not put back");
    } finally {
      localStorage.removeItem("adroit.font");
      root.removeProperty("--terminal-font");
    }
  },
};
export const SessionWithArrangedDetails: StoryObj = {
  beforeEach: () => {
    keepPanel({
      tabs: [
        {
          id: 0,
          title: "Work",
          icon: "git-branch",
          components: [place("files"), { component: "changes", beside: true, folded: false }],
        },
        {
          id: 1,
          title: "Talk",
          icon: null,
          components: [place("prompts"), { component: "links", beside: false, folded: true }],
        },
      ],
      foot: [place("status")],
    });
    return forgetPanel;
  },
  render: (_, context) => session("files", context),
  play: async ({ canvasElement }) => {
    const tabs = [...canvasElement.querySelectorAll<HTMLElement>(".panel-tab")]
      .map((one) => one.title)
      .join();
    if (tabs !== "Work,Talk") throw new Error(`the tabs are ${tabs}`);
    if (!canvasElement.querySelector(".details-line.beside .files"))
      throw new Error("the files are not beside the changes");
    if (!canvasElement.querySelector(".details-panel-foot .session-status"))
      throw new Error("the foot does not hold the status");
    canvasElement.querySelector<HTMLButtonElement>('.panel-tab[title="Talk"]')?.click();
    const links = canvasElement.querySelector('.details-part[data-component="links"]');
    if (!links?.classList.contains("folded")) throw new Error("the links do not start folded");
  },
};
export const SettingsGeneral: StoryObj = {
  render: () => settings("general"),
  play: async ({ canvasElement }) => {
    const scratch = await waitFor(() => {
      const field = canvasElement.querySelector<HTMLInputElement>(
        'input[aria-label="Scratch folder"]',
      );
      if (!field) throw new Error("the settings are not read yet");
      return field;
    });
    scratch.value = "scratch";
    scratch.dispatchEvent(new Event("change"));
    await waitFor(() =>
      expect(canvasElement.querySelector(".settings-said.wrong")?.textContent).toContain(
        "absolute",
      ),
    );
    expect(scratch.value).toBe("");
    expect(servingSwitch(canvasElement).disabled).toBe(false);
    expect(canvasElement.querySelector(`input[aria-label="${AT_LOGIN}"]`)).toBeNull();
  },
};
function generalSwitch(canvas: HTMLElement, label: string): HTMLInputElement {
  const found = canvas.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error("the settings are not read yet");
  return found;
}
function servingSwitch(canvas: HTMLElement): HTMLInputElement {
  return generalSwitch(canvas, "Serve the web page");
}
const AT_LOGIN = "Start the server at login";
const ELSEWHERE = "Web pages in browsers on other devices";
/** Settings of a machine whose server answers `now` of web pages shown elsewhere, and `then` once it is switched. */
function elsewhere(now: SitesAccess, then: SitesAccess = now) {
  return settings("general", {
    ask: async (request) => {
      const reply = await ASK_SETTINGS(request);
      return reply.op === "machine"
        ? { ...reply, settings: { ...reply.settings, sites_address: now.given ?? "" } }
        : reply;
    },
    askServer: async (request) => ({
      op: "sites_access",
      ...(request.op === "set_sites_access" ? then : now),
    }),
  });
}
async function elsewhereSwitch(canvas: HTMLElement) {
  const input = await waitFor(() => {
    const found = generalSwitch(canvas, ELSEWHERE);
    expect(found.closest(".settings-row")?.querySelector(".settings-said")?.textContent).not.toBe(
      "Looking…",
    );
    return found;
  });
  const said = input.closest(".settings-row")?.querySelector(".settings-said");
  return { input, said: () => said?.textContent };
}
const AT_ELSEWHERE = "https://mac-studio.tail1234.ts.net:8443";
export const SettingsWebPagesElsewhere: StoryObj = {
  render: () =>
    elsewhere(
      { on: false, made_here: false },
      { on: true, made_here: true, address: AT_ELSEWHERE },
    ),
  play: async ({ canvasElement }) => {
    const { input, said } = await elsewhereSwitch(canvasElement);
    expect([input.checked, input.disabled, said()]).toEqual([false, false, ""]);
    input.click();
    await waitFor(() => expect(said()).toBe(`On at ${AT_ELSEWHERE}`));
    expect([input.checked, input.disabled]).toEqual([true, false]);
  },
};
/** What could not be turned on stays off, and says what to do. */
export const SettingsWebPagesElsewhereDenied: StoryObj = {
  render: () =>
    elsewhere(
      { on: false, made_here: false },
      {
        on: false,
        made_here: false,
        advice: {
          text: "Tailscale lets only an administrator change this on the machine, and Adroit does not run as one. Run this there once to allow your user, then try again:",
          command: "sudo tailscale set --operator=$USER",
        },
      },
    ),
  play: async ({ canvasElement }) => {
    const { input, said } = await elsewhereSwitch(canvasElement);
    input.click();
    await waitFor(() => expect(said()).toContain("--operator=$USER"));
    // Still there for who comes back from running it.
    dispatchEvent(new Event("focus"));
    await new Promise((done) => setTimeout(done, 50));
    expect(said()).toContain("--operator=$USER");
    expect([input.checked, input.disabled]).toEqual([false, false]);
  },
};
/** What the user set up by hand is theirs to take away. */
export const SettingsWebPagesElsewhereByHand: StoryObj = {
  render: () =>
    elsewhere({
      on: true,
      made_here: false,
      address: AT_ELSEWHERE,
      advice: {
        text: "This was set up outside Adroit, so Adroit leaves it as it is. To remove it, run this on the machine:",
        command: "tailscale serve --https=8443 --set-path=/ off",
      },
    }),
  play: async ({ canvasElement }) => {
    const { input } = await elsewhereSwitch(canvasElement);
    expect([input.checked, input.disabled]).toEqual([true, true]);
  },
};
/** An address given for a proxy of the user's own is used instead. */
export const SettingsWebPagesElsewhereGiven: StoryObj = {
  render: () => elsewhere({ on: false, made_here: false, given: "https://pages.example.net" }),
  play: async ({ canvasElement }) => {
    const { input, said } = await elsewhereSwitch(canvasElement);
    expect([input.checked, input.disabled]).toEqual([false, true]);
    expect(said()).toContain("https://pages.example.net");
  },
};

/** In the desktop app, for the computer it runs on. */
export const SettingsGeneralOfTheApp: StoryObj = {
  render: () => {
    let kept = true;
    return settings(
      "general",
      {
        atLogin: {
          read: async () => kept,
          set: async (on) => {
            if (on) throw new Error("the server runs in a terminal");
            kept = on;
          },
        },
      },
      settingsWindow(),
    );
  },
  play: async ({ canvasElement }) => {
    const login = await waitFor(() => {
      const found = generalSwitch(canvasElement, AT_LOGIN);
      expect(found.disabled).toBe(false);
      return found;
    });
    const said = () => login.closest(".settings-row")?.querySelector(".settings-said")?.textContent;
    expect(login.checked).toBe(true);
    login.click();
    await waitFor(() => expect(login.disabled).toBe(false));
    expect(login.checked).toBe(false);
    expect(said()).toBe("");
    login.click();
    await waitFor(() => expect(said()).toBe("the server runs in a terminal"));
    expect(login.checked).toBe(false);
  },
};
/** The app could not learn how the service stands, so it does not offer to change it. */
export const SettingsGeneralOfTheAppUnread: StoryObj = {
  render: () =>
    settings(
      "general",
      {
        atLogin: {
          read: async () => {
            throw new Error("adroit could not be run");
          },
          set: async () => {},
        },
      },
      settingsWindow(),
    ),
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector(".settings-said.wrong")?.textContent).toBe(
        "adroit could not be run",
      ),
    );
    expect(generalSwitch(canvasElement, AT_LOGIN).disabled).toBe(true);
  },
};
/** In a browser running from the machine's own page, which it cannot turn off under itself. */
export const SettingsGeneralFromTheServedPage: StoryObj = {
  render: () => settings("general", { servesThisWindow: true }),
  play: async ({ canvasElement }) => {
    const serving = await waitFor(() => servingSwitch(canvasElement));
    expect(serving.checked).toBe(true);
    expect(serving.disabled).toBe(true);
  },
};
/** The page was turned off elsewhere while this browser had it open. */
export const SettingsGeneralFromAPageNoLongerServed: StoryObj = {
  render: () =>
    settings("general", {
      servesThisWindow: true,
      ask: async (request) => {
        if (request.op === "set_machine") return { op: "set" };
        const reply = await ASK_SETTINGS(request);
        return reply.op === "machine"
          ? { ...reply, settings: { ...reply.settings, serve_page: false } }
          : reply;
      },
    }),
  play: async ({ canvasElement }) => {
    const serving = await waitFor(() => servingSwitch(canvasElement));
    expect(serving.disabled).toBe(false);
    serving.click();
    await waitFor(() =>
      expect(serving.closest(".settings-row")?.querySelector(".settings-said")?.textContent).toBe(
        "",
      ),
    );
    expect(serving.checked).toBe(true);
    expect(serving.disabled).toBe(true);
  },
};
export const SettingsAppearance: StoryObj = { render: () => settings("appearance") };
export const SettingsEditor: StoryObj = { render: () => settings("editor") };
export const SettingsEditorOfTheApp: StoryObj = {
  render: () =>
    settings(
      "editor",
      { editors: async () => [{ id: "adroit.neovim", name: "Neovim" }] },
      settingsWindow(),
    ),
};
function forgetNotify(): void {
  for (const key of ["notify-waiting", "notify.wait", "notify.done", "notify.fail"])
    localStorage.removeItem(`adroit.${key}`);
}
/** The notifications of who had turned them all off, with one turned on again. */
export const SettingsWindow: StoryObj = {
  render: () => {
    forgetNotify();
    localStorage.setItem("adroit.notify-waiting", "off");
    return settings("window");
  },
  play: async ({ canvasElement }) => {
    const toggles = () =>
      [...canvasElement.querySelectorAll<HTMLInputElement>('input[role="switch"]')].map(
        (one) => [one.ariaLabel, one.checked] as const,
      );
    try {
      expect(toggles()).toEqual([
        ["Waiting on you", false],
        ["Completed", false],
        ["Failed", false],
      ]);
      canvasElement.querySelector<HTMLInputElement>('input[aria-label="Failed"]')?.click();
      expect(keptNotify("fail")).toBe(true);
      expect(keptNotify("wait")).toBe(false);
      expect(keptNotify("done")).toBe(false);
    } finally {
      forgetNotify();
    }
  },
};
export const SettingsAbout: StoryObj = { render: () => settings("about") };
export const SettingsAboutOfTheApp: StoryObj = {
  render: () =>
    settings(
      "about",
      {
        appVersion: async () => "0.2.0",
        askServer: async () => ({ op: "about", version: "0.1.0", service: true }),
      },
      settingsWindow(),
    ),
};

/** A machine that pairs the device asking only when given the code it shows. */
function askPairing(): AskPairing {
  let open = false;
  const now = Date.now();
  const days = (count: number) => now - count * 24 * 60 * 60 * 1000;
  let peers: Peer[] = [
    {
      client: "b7e1c94d0a2f6e3b5c8d",
      name: "MacBook Air",
      paired_ms: days(40),
      linked_ms: days(3),
    },
    {
      client: "c81d22f0b9a7e6d5c4b3",
      name: "Safari on macOS",
      paired_ms: days(12),
      linked_ms: now,
      linked: true,
      yours: true,
    },
    { client: "0a9b8c7d6e5f4a3b2c1d", name: "iPhone" },
  ];
  let waiting = [{ id: 3, name: "iPhone", client: "4f0a91e2c3d4b5a6e7f8" }];
  return async (request) => {
    switch (request.op) {
      case "peers":
        return { op: "peers", peers };
      case "status":
        return { op: "status", open, requests: open ? waiting : [], attempts: [] };
      case "open":
        open = true;
        return { op: "done" };
      case "close":
        open = false;
        return { op: "done" };
      case "waiting":
        return { op: "waiting", requests: waiting };
      case "approve": {
        if (request.code.replace(/[\s-]/g, "") !== "123456")
          return { op: "refused", reason: "the codes did not match" };
        const asked = waiting.find((one) => one.id === request.id);
        waiting = [];
        if (asked)
          peers = [...peers, { client: asked.client, name: asked.name, paired_ms: Date.now() }];
        open = false;
        return { op: "paired", client: asked?.client ?? "" };
      }
      case "reject":
        waiting = waiting.filter((one) => one.id !== request.id);
        return { op: "done" };
      case "forget":
        peers = peers.filter((one) => one.client !== request.client);
        return { op: "done" };
      default:
        return { op: "done" };
    }
  };
}

function connections(ask: AskPairing) {
  const frame = framed();
  settingsScreen(frame, "connections", {
    machine: "mac-studio",
    ask: ASK_SETTINGS,
    askPairing: ask,
  });
  return frame.element;
}

const labelled = (root: HTMLElement, label: string) =>
  waitFor(() => {
    const found = [...root.querySelectorAll("button")].find(
      (one) => one.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no ${label} button yet`);
    return found;
  });

/** Pairing allowed and one device asking, its wrong code refused. */
export const SettingsConnections: StoryObj = {
  render: () => connections(askPairing()),
  play: async ({ canvasElement }) => {
    (await labelled(canvasElement, "Allow pairing")).click();
    const code = await waitFor(() => {
      const field = canvasElement.querySelector<HTMLInputElement>(
        'input[aria-label="Code shown on iPhone"]',
      );
      if (!field) throw new Error("no request yet");
      return field;
    });
    const pair = await labelled(canvasElement, "Pair");
    expect(pair.disabled).toBe(true);
    code.value = "000 000";
    code.dispatchEvent(new Event("input"));
    expect(code.value).toBe("000-000");
    pair.click();
    await waitFor(() =>
      expect(canvasElement.querySelector(".settings-said.wrong")?.textContent).toBe(
        "Not paired with iPhone: the codes did not match. If it still asks, it shows a new code.",
      ),
    );
  },
};

/** The device asking paired with the code it shows, and listed with the others. */
export const SettingsConnectionsPaired: StoryObj = {
  render: () => connections(askPairing()),
  play: async ({ canvasElement }) => {
    (await labelled(canvasElement, "Allow pairing")).click();
    const code = await waitFor(() => {
      const field = canvasElement.querySelector<HTMLInputElement>(
        'input[aria-label="Code shown on iPhone"]',
      );
      if (!field) throw new Error("no request yet");
      return field;
    });
    const pair = await labelled(canvasElement, "Pair");
    expect(pair.disabled).toBe(true);
    code.value = "123456";
    code.dispatchEvent(new Event("input"));
    expect(code.value).toBe("123-456");
    pair.click();
    await waitFor(() => expect(canvasElement.textContent).toContain("Paired iPhone."));
    await waitFor(() =>
      expect(
        [...canvasElement.querySelectorAll(".settings-row-name")].map((one) => one.textContent),
      ).toEqual([
        "Allow pairing",
        "Safari on macOS (this device)",
        "MacBook Air",
        "iPhone",
        "iPhone",
      ]),
    );
  },
};

/** A temporary connection failure explains how to try again. */
export const SettingsConnectionsElsewhere: StoryObj = {
  render: () =>
    connections(async () => {
      throw new Error("the pairing stream was reset");
    }),
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector(".settings-page-note")?.textContent).toContain(
        "Reconnect to the machine and try again",
      ),
    );
  },
};
/** Every machine listed, which of its environments the tree shows, and one heard on the network. */
export const SettingsMachines: StoryObj = {
  render: () => settings("machines", { machines: machinesHere() }),
  play: async ({ canvasElement }) => {
    const shown = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLInputElement>(
        '[aria-label="Show Nightly of build box in the tree"]',
      );
      if (!found) throw new Error("the environment left out is not listed");
      return found;
    });
    expect(shown.checked).toBe(false);
    shown.click();
    await waitFor(() =>
      expect(
        canvasElement.querySelector<HTMLInputElement>(
          '[aria-label="Show Nightly of build box in the tree"]',
        )?.checked,
      ).toBe(true),
    );
    await waitFor(() => expect(canvasElement.textContent).toContain("Living room Mac"));
  },
};

/** Settings' keys over a keys.toml, forgotten again when the story is left. */
function keysWith(text: string): StoryObj {
  return {
    beforeEach: () => () => {
      localStorage.removeItem("adroit.keys");
      localStorage.removeItem("adroit.keys.used");
      useKeyFile(undefined);
    },
    render: () => {
      localStorage.removeItem("adroit.keys.used");
      if (text === "") localStorage.removeItem("adroit.keys");
      else localStorage.setItem("adroit.keys", text);
      return settings("keys");
    },
  };
}

function button(canvas: HTMLElement, text: string): HTMLButtonElement {
  const found = [...canvas.querySelectorAll<HTMLButtonElement>("button")].find(
    (one) => one.textContent === text,
  );
  if (!found) throw new Error(`no ${text} button`);
  return found;
}

const SOME_KEYS = '# mine\n[global]\n"Ctrl+n" = "cursor.down"\n\n[tree]\nj = "none"\n';

export const SettingsKeys: StoryObj = {
  ...keysWith(SOME_KEYS),
  play: async ({ canvasElement }) => {
    const row = [...canvasElement.querySelectorAll<HTMLElement>(".action-row")].find(
      (one) => one.querySelector("code")?.textContent === "cursor.down",
    );
    const chips = [...(row?.querySelectorAll(".chip-key") ?? [])].map((one) =>
      one.textContent?.trim(),
    );
    if (chips.join() !== "Ctrl+n,↓Tree · Details · Files,jDetails · Files")
      throw new Error(`the chips are ${chips.join()}`);
    if (!row?.querySelector(".binding-mark")) throw new Error("cursor.down is not marked changed");
  },
};

export const SettingsKeysByArea: StoryObj = {
  ...keysWith(SOME_KEYS),
  play: async ({ canvasElement }) => {
    button(canvasElement, "By area").click();
    const gone = canvasElement.querySelector(".binding.gone")?.textContent ?? "";
    if (!gone.includes("cursor.down")) throw new Error(`taken away: ${gone}`);
    const restore = button(canvasElement, "Restore");
    restore.click();
    if (localStorage.getItem("adroit.keys")?.includes("j ="))
      throw new Error("j is still taken away");
    if (!localStorage.getItem("adroit.keys")?.startsWith("# mine"))
      throw new Error("the comment went");
    // Taken away again through its form, as the screenshot shows it.
    canvasElement.querySelector<HTMLElement>('[data-focus="binding:tree:j"]')?.click();
    button(canvasElement, "Delete").click();
    if (!canvasElement.querySelector(".binding.gone")) throw new Error("j was not taken away");
  },
};

export const SettingsKeysRecording: StoryObj = {
  ...keysWith(""),
  play: async ({ canvasElement }) => {
    const row = [...canvasElement.querySelectorAll<HTMLElement>(".action-row")].find(
      (one) => one.querySelector("code")?.textContent === "cursor.up",
    );
    if (!row) throw new Error("no action to add keys to");
    row.querySelector<HTMLElement>(".chip-add")?.click();
    const field = canvasElement.querySelector<HTMLInputElement>(".binding-recorder.recording");
    if (!field) throw new Error("adding keys does not record them");
    for (const [key, ctrlKey] of [
      ["q", true],
      ["k", true],
    ] as const)
      field.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true }));
    if (field.value !== "Ctrl+q k") throw new Error(`recorded ${field.value}`);
    const notes = canvasElement.querySelector(".binding-notes")?.textContent ?? "";
    if (!notes.includes("Ctrl+q k is pane.up")) throw new Error(`said ${notes}`);
  },
};

export const SettingsKeysFile: StoryObj = {
  ...keysWith(""),
  play: async ({ canvasElement }) => {
    button(canvasElement, "Edit keys.toml").click();
    const write = (text: string) => {
      const file = canvasElement.querySelector<HTMLTextAreaElement>(".settings-keys-file");
      if (!file) throw new Error("no keys.toml to write");
      file.value = text;
      button(canvasElement, "Keep").click();
    };
    const changed = () =>
      [...canvasElement.querySelectorAll(".action-row:has(.binding-mark) code")].map(
        (one) => one.textContent,
      );
    const wrong = () => canvasElement.querySelector(".settings-keys-wrong")?.textContent ?? "";
    write('[tree]\n"Ctrl+n" = "cursor.down"\nj = "none"\n');
    if (wrong() !== "") throw new Error(wrong());
    if (changed().join() !== "cursor.down") throw new Error(`changed: ${changed().join()}`);
    write('[tree]\n"Ctrl+n" = "cursor.sideways"\n');
    if (!wrong().includes("cursor.sideways")) throw new Error(`said ${wrong()}`);
    // Left as the screenshot shows it; put back when the story is left.
    write('[tree]\n"Ctrl+n" = "cursor.down"\nj = "none"\n');
  },
};
/** What a machine or the app runs, turned on and off, installed and uninstalled as a real one would. */
function extensionsOf(start: readonly Configured[]): AskSettings {
  let kept = [...start];
  const offered: Configured = {
    id: "example.weather",
    name: "Weather",
    about: "The weather where the machine stands, beside its meters.",
    version: "0.3.1",
    permissions: ["agents"],
    builtin: false,
    from: "https://github.com/example/weather",
    settings: [{ key: "place", title: "Place", type: "string", value: "Sapporo" }],
  };
  return async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    switch (request.op) {
      case "list":
        return { op: "listed", extensions: kept };
      case "enable":
        kept = kept.map((one) =>
          one.id === request.extension ? { ...one, enabled: request.on } : one,
        );
        return { op: "set" };
      case "inspect":
        return /^(https:\/\/|~?\/)/.test(request.from)
          ? { op: "inspected", extension: { ...offered, from: request.from } }
          : {
              op: "refused",
              reason: `${request.from} is neither a repository's address nor a folder`,
            };
      case "install":
        kept = [...kept, { ...offered, from: request.from }];
        return { op: "set" };
      case "uninstall":
        kept = kept.filter((one) => one.id !== request.extension);
        return { op: "set" };
      default:
        return { op: "set" };
    }
  };
}

const minutes = {
  key: "every",
  title: "Minutes between readings",
  type: "number",
  value: 5,
} as const;

const MACHINE_EXTENSIONS: Configured[] = [
  {
    id: "example.disk",
    name: "Disk",
    about: "The largest folders of the machine.",
    version: "1.2.0",
    builtin: false,
    from: "https://github.com/example/disk",
    settings: [{ key: "hidden", title: "Count hidden folders", type: "boolean", value: true }],
  },
  {
    id: "adroit.git",
    name: "Git",
    about: "Branches, changes and worktrees of Git repositories.",
    version: "0.1.0",
    settings: [],
  },
  {
    id: "adroit.jj",
    name: "Jujutsu",
    about: "Changes and workspaces of jj repositories.",
    version: "0.1.0",
    enabled: false,
    settings: [],
  },
  {
    id: "adroit.github",
    name: "GitHub",
    about: "Pull requests and issues of a worktree's repository, read with gh.",
    version: "0.1.0",
    permissions: ["vcs"],
    settings: [minutes],
  },
  {
    id: "adroit.usage-limits",
    name: "Usage limits",
    about: "How much of the limits of the agents' accounts is used.",
    version: "0.1.0",
    permissions: ["agents"],
    settings: [
      { key: "claude", title: "Show Claude Code's limits", type: "boolean", value: true },
      { key: "codex", title: "Show Codex's limits", type: "boolean", value: true },
      minutes,
    ],
  },
  {
    id: "adroit.resources",
    name: "Resources",
    about: "Processor, graphics, memory and storage of the machine.",
    version: "0.1.0",
    settings: [
      { key: "every", title: "Seconds between readings", type: "number", value: 5 },
      { key: "unit", title: "Unit", type: "choice", of: ["GB", "GiB"], value: "GB" },
    ],
  },
];

const APP_EXTENSIONS: Configured[] = [
  {
    id: "adroit.neovim",
    name: "Neovim",
    about: "Opens files in nvim, with your own configuration.",
    version: "0.1.0",
    runs: "window",
    settings: [],
  },
  {
    id: "adroit.helix",
    name: "Helix",
    about: "Opens files in hx, with your own configuration.",
    version: "0.1.0",
    runs: "window",
    problem: "hx is not installed on this computer",
    settings: [],
  },
  {
    id: "adroit.emacs",
    name: "Emacs",
    about: "Opens files in emacs, with your own configuration.",
    version: "0.1.0",
    runs: "window",
    enabled: false,
    settings: [],
  },
  {
    id: "adroit.other-editor",
    name: "Other editor",
    about: "Opens files in any editor that runs in a terminal.",
    version: "0.1.0",
    runs: "window",
    settings: [
      {
        key: "command",
        title: "Command, run with the file after it",
        type: "string",
        value: "kak",
      },
    ],
  },
];

/** The settings of the desktop app; its links lead between the pages within the story. */
function extensionSettings(start: SettingsPlace): HTMLElement {
  const frame = settingsWindow();
  const parts = {
    machine: "mac-studio",
    ask: extensionsOf(MACHINE_EXTENSIONS),
    askApp: extensionsOf(APP_EXTENSIONS),
    editors: async () => [{ id: "adroit.neovim", name: "Neovim" }],
  };
  const follow = () => {
    if (!frame.element.isConnected) return removeEventListener("hashchange", follow);
    const place = settingsPlace(location.hash);
    if (place !== undefined) settingsScreen(frame, place, parts);
  };
  addEventListener("hashchange", follow);
  settingsScreen(frame, start, parts);
  return frame.element;
}

export const SettingsExtensions: StoryObj = { render: () => extensionSettings("extensions") };
export const SettingsExtensionBuiltIn: StoryObj = {
  render: () => extensionSettings("extension:adroit.github"),
};
export const SettingsExtensionInstalled: StoryObj = {
  render: () => extensionSettings("extension:example.disk"),
};
export const SettingsExtensionsOfTheApp: StoryObj = {
  render: () => extensionSettings("app-extensions"),
};
export const SettingsOtherEditor: StoryObj = {
  render: () => extensionSettings("app-extension:adroit.other-editor"),
};

function profileSettings(
  state: "native" | "command" | "empty" | "unknown" | "unsupported" | "pi" | "opencode",
) {
  const frame = framed();
  let serial = 0;
  let catalog: ProfileCatalog = {
    revision: "initial",
    default_profile: state === "empty" ? null : "work",
    profiles:
      state === "empty"
        ? []
        : [
            {
              id: "work",
              label:
                state === "command"
                  ? "work"
                  : state === "unsupported"
                    ? "future-provider"
                    : state === "pi"
                      ? "Pi"
                      : state === "opencode"
                        ? "OpenCode"
                        : "Claude Code",
              revision: "work-account",
              definition:
                state === "command"
                  ? {
                      id: "work",
                      kind: "acp",
                      command: ["my-acp-v2-agent", "--profile", "work account"],
                    }
                  : state === "unsupported"
                    ? { id: "work", kind: "future-provider", policy: { scope: "work" } }
                    : state === "pi" || state === "opencode"
                      ? {
                          id: "work",
                          kind: state,
                          program: `/opt/homebrew/bin/${state}`,
                          ...(state === "pi" ? { model: "provider/model" } : {}),
                        }
                      : {
                          id: "work",
                          kind: "claude",
                          configDir: "/Users/me/accounts/work-claude",
                          program: "/opt/homebrew/bin/claude",
                          args: ["--verbose"],
                          defaults: { mode: "plan" },
                        },
            },
          ],
  };
  const ask: AskProfiles = async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (request.op === "status")
      return {
        op: "status",
        profile: request.profile,
        status: state === "unknown" ? "unknown" : "signedIn",
      };
    if (request.op === "login")
      return {
        op: "login",
        terminal: {
          id: "0123456789abcdef0123456789abcdef",
          cwd: "/Users/me",
          title: "Native sign-in",
          running: true,
          cols: 80,
          rows: 24,
        },
      };
    if (request.op === "edit") {
      const change = request.change;
      const revision = `edit-${++serial}`;
      if (change.kind === "save")
        catalog = {
          ...catalog,
          revision,
          profiles: [
            ...catalog.profiles.filter((one) => one.id !== change.id),
            {
              id: change.id,
              label: String(change.definition.name ?? change.id),
              definition: { ...change.definition, id: change.id },
              revision,
            },
          ],
        };
      else if (change.kind === "remove")
        catalog = {
          ...catalog,
          revision,
          default_profile: catalog.default_profile === change.id ? null : catalog.default_profile,
          profiles: catalog.profiles.filter((one) => one.id !== change.id),
        };
      else catalog = { ...catalog, revision, default_profile: change.profile };
    }
    return { op: "listed", catalog };
  };
  settingsScreen(frame, "agents", {
    machine: "mac-studio",
    ask: ASK_SETTINGS,
    profileAsk: ask,
    profileKey: `storybook-profiles-${state}`,
    openTerminal: () => {},
  });
  return frame.element;
}

async function checkProfileStory(context: StoryContext) {
  const canvas = context.canvasElement;
  let clicked = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    const check = [...canvas.querySelectorAll<HTMLButtonElement>("button")].find(
      (one) => one.textContent === "Check sign-in",
    );
    if (!clicked && check && !check.disabled) {
      check.click();
      clicked = true;
    }
    const state = canvas.querySelector('[aria-label="Sign-in status"]')?.textContent;
    if (clicked && (state === "Signed in" || state === "Unknown")) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The profile story did not finish its explicit sign-in check");
}

export const SettingsProfilesNative: StoryObj = {
  render: () => profileSettings("native"),
  play: checkProfileStory,
};
export const SettingsProfilesCustomCommand: StoryObj = { render: () => profileSettings("command") };
export const SettingsProfilesPi: StoryObj = { render: () => profileSettings("pi") };
export const SettingsProfilesOpenCode: StoryObj = { render: () => profileSettings("opencode") };
export const SettingsProfilesEmpty: StoryObj = { render: () => profileSettings("empty") };
export const SettingsProfilesUnknownAccount: StoryObj = {
  render: () => profileSettings("unknown"),
  play: checkProfileStory,
};
export const SettingsProfilesUnsupported: StoryObj = {
  render: () => profileSettings("unsupported"),
};

/** A session's messages have a tab once it has any, and the user decides there what is passed on. */
export const SessionMessages: StoryObj = {
  render: (_, context) => session("messages", context),
  play: async ({ canvasElement }) => {
    const button = (name: string) =>
      [...canvasElement.querySelectorAll<HTMLElement>(".messages button")].find(
        (one) => one.textContent?.trim() === name,
      );
    await waitFor(() => {
      if (!button("Pass on")) throw new Error("nothing waits to be passed on");
    });
    button("Pass on")?.click();
    await waitFor(() => {
      if (button("Pass on")) throw new Error("it still waits");
      const said = canvasElement.querySelector(".messages")?.textContent ?? "";
      if (!said.includes("Your words")) throw new Error(`the talk says ${said}`);
    });
  },
};
export const SessionWithoutMessages: StoryObj = {
  render: (_, context) => session("overview", context),
  play: async ({ canvasElement }) => {
    if (canvasElement.querySelector('.panel-tab[title="Messages"]'))
      throw new Error("there is a tab of messages with none");
  },
};

export const SessionImportedHistory: StoryObj = {
  render: (_, context) => session("imported", context),
};

function importedExample(): ImportedRecord[] {
  const sender = {
    id: "old-review",
    code: "ab23",
    agent: "claude",
    name: "Review the login",
    cwd: ROOT,
  };
  const recipient = {
    id: "old-fix",
    code: "cd45",
    agent: "codex",
    name: "Fix the retry path",
    cwd: ROOT,
  };
  const base = { source: "Previous Adroit", at: 1796781600000 };
  return [
    {
      ...base,
      sequence: 1,
      key: "message:old-request",
      kind: "message",
      sender,
      outside: null,
      recipient,
      message_kind: "request",
      body: "以前の依頼です。再送せず、記録として読み返せます。",
      delivered: false,
      delivered_at: null,
    },
    {
      ...base,
      sequence: 2,
      key: "relay:old-approved",
      kind: "relay",
      proposer: sender,
      recipients: [recipient],
      body: "Check the reconnect path with Japanese input.",
      decision: "approved",
      decided_at: 1796781601000,
    },
    {
      ...base,
      sequence: 3,
      key: "grant:old",
      at: null,
      kind: "grant",
      sender,
      recipient,
      allowed: true,
    },
    {
      ...base,
      sequence: 4,
      key: "timeline:old",
      kind: "timeline",
      conversation: recipient,
      ops: [
        {
          op: "add",
          id: "review",
          title: "Review the old reconnect flow",
          status: "completed",
          weight: 2.5,
          note: "Verified before migration.",
        },
      ],
    },
  ];
}

function timelineExample(): Tree[] {
  const now = Date.now();
  const step = (
    id: string,
    title: string,
    status: "completed" | "in_progress" | "pending",
    weight: number,
  ): Tree => ({
    task: {
      id,
      parent: "goal",
      title,
      status,
      weight,
      description: null,
      note:
        status === "completed"
          ? "Checked with two native hosts."
          : status === "in_progress"
            ? "Checking the reconnect path."
            : null,
    },
    status,
    progress: {
      pending: status === "pending" ? 1 : 0,
      in_progress: status === "in_progress" ? 1 : 0,
      completed: status === "completed" ? 1 : 0,
      blocked: 0,
    },
    leaves: 1,
    leaves_done: status === "completed" ? 1 : 0,
    started_ms: now - 600000,
    ended_ms: status === "completed" ? now - 60000 : null,
    history: [
      {
        at_ms: now - 60000,
        task: id,
        title,
        from: "pending",
        to: status,
        weight,
        description: null,
        note: "Verified the native handover.",
        before: 0,
        after: status === "completed" ? 1 : 0,
      },
    ],
    children: [],
  });
  return [
    {
      task: {
        id: "previous",
        parent: null,
        title: "Trace the old behavior",
        status: "completed",
        weight: 1,
        description: "Keep the compatibility checks.",
        note: "Recorded the old protocol.",
      },
      status: "completed",
      progress: { pending: 0, in_progress: 0, completed: 1, blocked: 0 },
      leaves: 1,
      leaves_done: 1,
      started_ms: now - 1800000,
      ended_ms: now - 1200000,
      history: [],
      children: [],
    },
    {
      task: {
        id: "goal",
        parent: null,
        title: "Keep peer delivery across restarts",
        status: "in_progress",
        weight: 1,
        description:
          "Retain the same correspondence on both sides.\n再起動しても届けた記録を残す。",
        note: null,
      },
      status: "in_progress",
      progress: { pending: 0.25, in_progress: 0.25, completed: 0.5, blocked: 0 },
      leaves: 4,
      leaves_done: 1,
      started_ms: now - 600000,
      ended_ms: null,
      history: [],
      children: [
        step("implementation", "Persist the native receipt", "completed", 3),
        step("review", "Verify a server restart", "in_progress", 1.5),
        step("spec", "Update the specification", "pending", 0.75),
        step("request", "Open a pull request", "pending", 0.75),
      ],
    },
  ];
}

export const SessionTimeline: StoryObj = {
  render: (_, context) => session("timeline", context),
  play: async ({ canvasElement }) => {
    const goal = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>('.timeline-tree[data-id="goal"]');
      if (!found) throw new Error("the plan is not read yet");
      return found;
    });
    expect(goal.querySelector(".timeline-heading")?.textContent).toContain("1 of 4");
    const past = canvasElement.querySelector('.timeline-tree[data-id="previous"]');
    expect(past?.querySelector(".timeline-heading")?.getAttribute("aria-expanded")).toBe("false");
    goal.querySelector<HTMLElement>(".detail-row")?.click();
    expect(goal.querySelector(".detail-open")?.textContent).toContain("Not started → Completed");
  },
};

function messagesExample(imported: boolean): MessageSource {
  const self = { code: "k7f3", session: "s-wait", name: "Lay the page out", cwd: ROOT };
  const chat = { code: "m4h2", session: "s-chat", name: "Scroll to a row", cwd: ROOT };
  const docs = { code: "p9qd", session: "s-docs", name: "Docs: explain the panel", cwd: ROOT };
  const minute = 60_000;
  const sent = (at: number): Message["delivery"] => ({
    state: "accepted",
    host: "host",
    at,
    native_message: null,
  });
  const messages: Message[] = imported
    ? []
    : [
        {
          sequence: 1,
          id: "asked",
          kind: "request",
          handling: "work",
          sender: self,
          recipient: chat,
          body: "Add a way to scroll the conversation to one entry, and release it.",
          at: NOW - 40 * minute,
          delivery: sent(NOW),
        },
        {
          sequence: 2,
          id: "answered",
          sender: chat,
          recipient: self,
          body: "Released as 0.21.0. 項目の id を渡して showEntry を呼んでください。",
          at: NOW - 24 * minute,
          delivery: sent(NOW),
        },
        {
          sequence: 3,
          id: "passed",
          kind: "relayed",
          handling: "user_words",
          relay: { proposal: "earlier", approved_at: NOW - 20 * minute },
          sender: self,
          recipient: chat,
          body: "Keep the old name working for one release.",
          at: NOW - 20 * minute,
          delivery: sent(NOW),
        },
        {
          sequence: 4,
          id: "lost",
          sender: self,
          recipient: chat,
          body: "Is the release out on npm as well?",
          at: NOW - 17 * minute,
          delivery: { state: "failed", host: "host", at: NOW, reason: "the session is stopped" },
        },
      ];
  const proposals: Proposal[] = imported
    ? []
    : [
        {
          sequence: 1,
          id: "names",
          proposer: docs,
          recipients: [self],
          body: "Use the new names of the tabs everywhere.",
          at: NOW - 5 * minute,
          decision: { state: "pending" },
        },
      ];
  const policy: Policy = {
    settings: { enabled: true, requests: true },
    opened_by: null,
    requesters: [{ sender: docs, allowed: false, choice: null }],
  };
  return {
    messages: async (after) => ({
      messages: messages.filter((one) => one.sequence > after),
      next: null,
      has_imported: imported,
    }),
    proposals: async (after) => ({
      proposals: proposals.filter((one) => one.sequence > after).map((one) => ({ ...one })),
      next: null,
      pending: 1,
    }),
    decide: async (id, to) => {
      const proposal = proposals.find((one) => one.id === id);
      if (!proposal) throw new Error(`no proposal ${id}`);
      if (to === null) {
        proposal.decision = { state: "declined", at: NOW };
        return;
      }
      proposal.decision = {
        state: "approved",
        at: NOW,
        selected: [...to],
        sent: ["now-sent"],
        missed: [],
      };
      messages.push({
        sequence: 5,
        id: "now-sent",
        kind: "relayed",
        handling: "user_words",
        relay: { proposal: id, approved_at: NOW },
        sender: docs,
        recipient: self,
        body: proposal.body,
        at: NOW,
        delivery: sent(NOW),
      });
    },
    policy: async (action) => {
      if (action.op === "grant") {
        const one = policy.requesters.find((each) => each.sender.code === action.sender);
        if (one) {
          one.choice = action.allowed;
          one.allowed = action.allowed ?? false;
        }
      }
      return structuredClone(policy);
    },
    imported: async () => ({ records: importedExample(), next: null }),
  };
}

function relayExample(): Proposal {
  return {
    sequence: 1,
    id: "release-words",
    proposer: {
      code: "k7f3",
      session: "release-plan",
      name: "Plan the release",
      cwd: "/src/adroit/next-Adroit",
    },
    recipients: [
      {
        code: "m4h2",
        session: "adapter-review",
        name: "Review the adapter",
        cwd: "/src/adroit/acp-adapter",
      },
      {
        code: "p9x6",
        session: "chat-review",
        name: "Review the conversation UI",
        cwd: "/src/adroit/adroit-chat",
      },
    ],
    body: "Please check the release candidate against the published API.\n\n日本語の入力と、再起動後の会話も確認してください。\nKeep <user words> exactly as written; do not publish a release yet.",
    at: NOW,
    decision: { state: "pending" },
  };
}

export const RelayReview: StoryObj = {
  render: (_, context) => {
    const root = session("overview", context);
    const proposal = relayExample();
    const review = relayReview(async (request) => {
      if (request.op === "count")
        return { op: "count", pending: proposal.decision.state === "pending" ? 1 : 0 };
      if (request.op === "read") return { op: "proposal", proposal };
      if (request.op === "approve") {
        proposal.decision = {
          state: "approved",
          at: NOW,
          selected: request.to,
          sent: request.to.map((code) => `reviewed-${code}`),
          missed: [],
        };
        return { op: "proposal", proposal };
      }
      if (request.op === "decline") {
        proposal.decision = { state: "declined", at: NOW };
        return { op: "proposal", proposal };
      }
      return { op: "proposals", proposals: [proposal], next: null, pending: 1 };
    });
    root.insertBefore(review.element, root.children[1] ?? null);
    queueMicrotask(() => review.review(proposal.id));
    return root;
  },
};

export const PhoneWideMessages: StoryObj = {
  render: (_, context) =>
    session("overview", context, undefined, true, false, undefined, {}, [
      {
        sessionId: "s",
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "m2",
          content: {
            type: "text",
            text:
              "\n\n" +
              "long-token".repeat(80) +
              "\n\n```text\n" +
              "long-code".repeat(80) +
              "\n```\n\n| Name | Value |\n| --- | --- |\n| Long | " +
              "cell".repeat(80) +
              " |\n",
          },
        },
      },
      {
        sessionId: "s",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "wide-output",
          title: "Read wide output",
          kind: "execute",
          status: "completed",
          rawOutput: "wide-output".repeat(100),
        },
      },
      {
        sessionId: "s",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "wide-path",
          title: "Edit a deep file",
          kind: "edit",
          status: "completed",
          content: [
            {
              type: "diff",
              changes: [
                {
                  operation: "modify",
                  path: `/home/user/${"deeply/nested/".repeat(8)}file.ts`,
                },
              ],
              patch: { format: "git_patch", text: "@@ -1 +1 @@\n-before\n+after\n" },
            },
          ],
        },
      },
    ]),
};

export const SettingsMenu: StoryObj = {
  render: () => {
    location.hash = "#/settings";
    return settings("general");
  },
};
export const SettingsDetailsTouch: StoryObj = {
  render: () => {
    forgetPanel();
    keepPanel(keptPanel());
    return settings("details");
  },
};

export const SettingsGeneralTouch: StoryObj = { render: () => settings("general") };
