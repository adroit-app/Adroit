// The machine's General settings: what keeps it awake, whether it serves the
// web page and announces itself, where scratch sessions run, and what the picker offers. Each change is kept in the machine's
// settings file as soon as it is made.

import { element } from "./dom.ts";
import { DEFAULT } from "./environments.ts";
import type { MachineChange, MachineSettings, SettingsReply } from "./settings.ts";
import type { AskSettings } from "./settings-fields.ts";
import {
  said as saidLine,
  settingGroup,
  settingRow,
  settingsNote,
  textArea,
  textField,
  toggle,
} from "./settings-form.ts";

/** The folders a field holding one a line names. */
export function folderLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Where scratch sessions run while the settings name no folder, in the environment `id`. */
export function scratchByDefault(id = DEFAULT): string {
  const own = id === DEFAULT ? "" : `environments/${id}/`;
  return `~/.local/share/adroit/${own}scratch`;
}

/** Whether the settings of the environment `id` say if the page is served and the machine announced: the machine reads them from the default one's alone. */
export function offersServing(id = DEFAULT): boolean {
  return id === DEFAULT;
}

export function generalPage(
  machine: string,
  ask: AskSettings,
  environment?: string,
  servesThisWindow = false,
): HTMLElement {
  const body = element("div", { className: "settings-general" }, settingsNote("Reading…"));
  void asked(ask, { op: "machine" }).then((reply) => {
    if (reply.op !== "machine") {
      body.replaceChildren(problem(reply));
      return;
    }
    body.replaceChildren(...rows(machine, reply.settings, ask, environment, servesThisWindow));
  });
  return body;
}

/** Keeps a change to the machine's settings, saying how it went, and puts `back` what was there when it is refused. */
export function keeper(ask: AskSettings) {
  return async (
    change: MachineChange,
    control: HTMLInputElement | HTMLTextAreaElement,
    said: HTMLElement,
    back: () => void,
  ): Promise<boolean> => {
    control.disabled = true;
    said.classList.remove("wrong");
    said.textContent = "Keeping…";
    const reply = await asked(ask, { op: "set_machine", change });
    control.disabled = false;
    if (reply.op === "set") {
      said.textContent = "";
      return true;
    }
    said.classList.add("wrong");
    said.textContent = reply.op === "refused" ? reply.reason : "It was not kept";
    back();
    return false;
  };
}

function rows(
  machine: string,
  now: MachineSettings,
  ask: AskSettings,
  environment: string | undefined,
  servesThisWindow: boolean,
): HTMLElement[] {
  const keep = keeper(ask);

  const awakeSaid = saidLine();
  const awake = toggle(now.keep_awake, (on) => {
    void keep({ key: "keep_awake", value: on }, awake, awakeSaid, () => {
      awake.checked = !on;
    });
  });

  const pageSaid = saidLine();
  const page = toggle(now.serve_page ?? false, (on) => {
    void keep({ key: "serve_page", value: on }, page, pageSaid, () => {
      page.checked = !on;
    }).then(holdPage);
  });
  // Only turning it off is refused: a page left open after it was turned off elsewhere may turn it on.
  const holdPage = () => {
    page.disabled = servesThisWindow && page.checked;
  };
  holdPage();

  const announceSaid = saidLine();
  const announce = toggle(now.announce ?? false, (on) => {
    void keep({ key: "announce", value: on }, announce, announceSaid, () => {
      announce.checked = !on;
    });
  });

  const scratchSaid = saidLine();
  let scratchKept = now.scratch_dir;
  const scratch = textField({
    value: now.scratch_dir,
    placeholder: scratchByDefault(environment),
    mono: true,
    changed: (value) => {
      const dir = value.trim();
      void keep({ key: "scratch_dir", value: dir }, scratch, scratchSaid, () => {
        scratch.value = scratchKept;
      }).then((kept) => {
        if (kept) scratchKept = dir;
      });
    },
  });

  const opensSaid = saidLine();
  const opens = toggle(now.delegation?.enabled ?? true, (on) => {
    void keep({ key: "delegation_enabled", value: on }, opens, opensSaid, () => {
      opens.checked = !on;
    });
  });

  const worksSaid = saidLine();
  const works = toggle(now.delegation?.requests ?? true, (on) => {
    void keep({ key: "delegation_requests", value: on }, works, worksSaid, () => {
      works.checked = !on;
    });
  });

  const ghqSaid = saidLine();
  const ghq = toggle(now.picker.ghq, (on) => {
    void keep({ key: "picker_ghq", value: on }, ghq, ghqSaid, () => {
      ghq.checked = !on;
    });
  });

  const rootsSaid = saidLine();
  let rootsKept = now.picker.roots;
  const roots = textArea({
    value: now.picker.roots.join("\n"),
    placeholder: "~/src",
    mono: true,
    changed: (value) => {
      const folders = folderLines(value);
      void keep({ key: "picker_roots", value: folders }, roots, rootsSaid, () => {
        roots.value = rootsKept.join("\n");
      }).then((kept) => {
        if (kept) rootsKept = folders;
      });
    },
  });

  return [
    settingGroup(
      undefined,
      settingRow(
        {
          label: `Keep ${machine} awake`,
          hint: "While a session runs on it, even with no window open; the display still sleeps. Sessions started once its server starts again take the change.",
          said: awakeSaid,
        },
        awake,
      ),
      ...(offersServing(environment)
        ? [
            settingRow(
              {
                label: "Serve the web page",
                hint: `Adroit in a browser: on ${machine} itself, and on other machines over the HTTPS address tailscale serve gives it. Takes effect at once; a browser still has to be paired.${servesThisWindow ? " This window runs from that page, so it cannot turn it off; the desktop app can." : ""}`,
                said: pageSaid,
              },
              page,
            ),
            ...(now.announce === undefined
              ? []
              : [
                  settingRow(
                    {
                      label: "Announce on the local network",
                      hint: `Adroit's apps there offer ${machine} as a machine to add, and find it again when its address changes. Anyone on the network can see its name and its key's fingerprint; pairing still takes a code. Takes effect at once.`,
                      said: announceSaid,
                    },
                    announce,
                  ),
                ]),
          ]
        : []),
    ),
    settingGroup(
      "Starting sessions",
      settingRow(
        {
          label: "Scratch folder",
          hint: "Where scratch sessions run, each in a folder of its own; empty for Adroit's own.",
          said: scratchSaid,
        },
        scratch,
      ),
      settingRow(
        {
          label: "Offer ghq's repositories",
          hint: "The picker lists the repositories ghq keeps.",
          said: ghqSaid,
        },
        ghq,
      ),
      settingRow(
        {
          label: "Folders to offer",
          hint: "One a line: the picker lists the folders in each.",
          said: rootsSaid,
        },
        roots,
      ),
    ),
    ...(now.delegation
      ? [
          settingGroup(
            "Between sessions",
            settingRow(
              {
                label: "Let sessions start others",
                hint: "An agent can open a session and give it its first prompt.",
                said: opensSaid,
              },
              opens,
            ),
            settingRow(
              {
                label: "Let sessions ask each other for work",
                hint: "A session takes up work asked by the one that opened it, and by those you accept it from in its Messages. Off, what they ask arrives as information only.",
                said: worksSaid,
              },
              works,
            ),
          ),
        ]
      : []),
  ];
}

export function asked(
  ask: AskSettings,
  request: Parameters<AskSettings>[0],
): Promise<SettingsReply> {
  return Promise.resolve()
    .then(() => ask(request))
    .catch(
      (error: unknown): SettingsReply => ({
        op: "refused",
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
}

export function problem(reply: SettingsReply): HTMLElement {
  return element(
    "p",
    { className: "settings-error", role: "alert" },
    reply.op === "refused" ? reply.reason : "The settings cannot be read",
  );
}
