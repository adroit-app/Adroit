// The machine's General settings: what keeps it awake, whether it serves the
// web page and announces itself, where scratch sessions run, and what the picker offers. Each change is kept in the machine's
// settings file as soon as it is made.

import { element } from "./dom.ts";
import { DEFAULT } from "./environments.ts";
import type { AskServer } from "./server.ts";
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
import {
  ACCESS_WHY,
  type Advice,
  accessOpens,
  advised,
  type SitesAccess,
  sitesAccess,
} from "./site/access.ts";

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

/** Whether this computer's server starts when the user logs in, as the desktop app asks and sets it. */
export interface AtLogin {
  read(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

export function generalPage(
  machine: string,
  ask: AskSettings,
  environment?: string,
  servesThisWindow = false,
  atLogin?: AtLogin,
  askServer?: AskServer,
): HTMLElement {
  const body = element("div", { className: "settings-general" }, settingsNote("Reading…"));
  void asked(ask, { op: "machine" }).then((reply) => {
    if (reply.op !== "machine") {
      body.replaceChildren(problem(reply));
      return;
    }
    body.replaceChildren(
      ...rows(machine, reply.settings, ask, environment, servesThisWindow, atLogin, askServer),
    );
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

function atLoginRow(machine: string, atLogin: AtLogin): HTMLElement {
  const said = saidLine();
  const wrong = (error: unknown) => {
    said.classList.add("wrong");
    said.textContent = error instanceof Error ? error.message : String(error);
  };
  const login = toggle(false, (on) => {
    login.disabled = true;
    said.classList.remove("wrong");
    said.textContent = "Keeping…";
    void atLogin
      .set(on)
      .then(
        () => {
          said.textContent = "";
        },
        (error: unknown) => {
          login.checked = !on;
          wrong(error);
        },
      )
      .finally(() => {
        login.disabled = false;
      });
  });
  // Left disabled when it cannot be read: which way it stands is not known.
  login.disabled = true;
  void atLogin.read().then((on) => {
    login.checked = on;
    login.disabled = false;
  }, wrong);
  return settingRow(
    {
      label: "Start the server at login",
      hint: `Adroit's server on ${machine} starts when you log in, with no window open. Off, the one running goes on until you log out, and this app offers to start it when it is not running.`,
      said,
    },
    login,
  );
}

const same = (one: Advice | undefined, other: Advice | undefined): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

/** Turns web pages on for browsers on other devices, as it stands on the machine whoever changed it. */
function accessRow(machine: string, ask: AskServer): { element: HTMLElement; read(): void } {
  const said = saidLine();
  /** How it stood when it was looked at or changed last. */
  let known: SitesAccess | undefined;
  /** What a change was refused for, where a look alone does not tell. */
  let refused: Advice | undefined;
  let turn = 0;
  let turning = false;
  let drawn: string | undefined;
  const show = (access: SitesAccess) => {
    const { on, address, made_here, given } = access;
    const advice = refused ?? access.advice;
    control.checked = on;
    // What others made is theirs to take away, and an address given is used whatever this says.
    control.disabled = on ? !made_here : given !== undefined;
    const draws = JSON.stringify([on, address, given, advice]);
    // Left as it is for a press on it that gave the window the focus.
    if (draws === drawn) return;
    drawn = draws;
    said.classList.remove("wrong");
    const stands = given
      ? `The address below, ${given}, is used instead.`
      : on && `On at ${address}`;
    said.replaceChildren(
      ...(stands ? [stands] : []),
      ...(advice && (on || !given) ? [advised(advice)] : []),
    );
  };
  const go = (on?: boolean) => {
    const mine = ++turn;
    turning = on !== undefined;
    if (turning || !known) {
      control.disabled = true;
      drawn = undefined;
      said.classList.remove("wrong");
      said.textContent = on === undefined ? "Looking…" : on ? "Turning on…" : "Turning off…";
    }
    const change = async () => {
      const access = await sitesAccess(ask, on);
      if (on === undefined || access.on === on) return { access };
      // What a look tells of by itself is not kept, as the next look may find it mended.
      const look = await sitesAccess(ask);
      return { access: look, advice: same(look.advice, access.advice) ? undefined : access.advice };
    };
    change().then(
      ({ access, advice }) => {
        if (mine !== turn) return;
        turning = false;
        const stays = access.on === known?.on && same(access.advice, known.advice);
        if (on !== undefined || !stays) refused = advice;
        known = access;
        show(access);
      },
      (error: unknown) => {
        if (mine !== turn) return;
        turning = false;
        if (known) show(known);
        drawn = undefined;
        said.classList.add("wrong");
        said.textContent = error instanceof Error ? error.message : String(error);
      },
    );
  };
  const control = toggle(false, go);
  const row = settingRow(
    {
      label: "Web pages in browsers on other devices",
      hint: `See a site that runs on localhost, such as one an agent is building, in a tab on your iPhone or in another computer's browser. ${ACCESS_WHY} ${accessOpens(machine)} It is needed only on the machine whose address you open Adroit at, and the desktop app needs none of it.`,
      said,
    },
    control,
  );
  // It may have been changed outside Adroit meanwhile.
  const focused = () => {
    if (!row.isConnected) removeEventListener("focus", focused);
    else if (!turning) go();
  };
  addEventListener("focus", focused);
  go();
  return { element: row, read: () => go() };
}

function rows(
  machine: string,
  now: MachineSettings,
  ask: AskSettings,
  environment: string | undefined,
  servesThisWindow: boolean,
  atLogin: AtLogin | undefined,
  askServer: AskServer | undefined,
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

  const access =
    askServer && now.sites_address !== undefined ? accessRow(machine, askServer) : undefined;
  const sitesSaid = saidLine();
  let sitesKept = now.sites_address ?? "";
  const sites = textField({
    value: sitesKept,
    placeholder: "https://<this machine>:8443",
    mono: true,
    changed: (value) => {
      const address = value.trim();
      void keep({ key: "sites_address", value: address }, sites, sitesSaid, () => {
        sites.value = sitesKept;
      }).then((kept) => {
        if (!kept) return;
        sitesKept = address;
        access?.read();
      });
    },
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
      ...(atLogin && offersServing(environment) ? [atLoginRow(machine, atLogin)] : []),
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
            ...(now.sites_address === undefined
              ? []
              : [
                  ...(access ? [access.element] : []),
                  settingRow(
                    {
                      label: "Own address for web pages",
                      hint: `Only for an HTTPS proxy of your own, used instead of the switch above: the address it gives the port ${machine} serves web page tabs at. Leave it empty otherwise.`,
                      said: sitesSaid,
                    },
                    sites,
                  ),
                ]),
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
