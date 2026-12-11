// Machine profiles: an explicit save, followed by account actions on that saved context.
import { element } from "./dom.ts";
import {
  type AskProfiles,
  type MachineProfile,
  type ProfileCatalog,
  type ProfileEdit,
  type ProfileFields,
  profileDefinition,
  profileFields,
  signInLabel,
} from "./profiles.ts";
import type { Terminal } from "./terminals.ts";

export interface ProfilesParts {
  machine: string;
  key?: string;
  ask: AskProfiles;
  openTerminal?: (terminal: Terminal) => void;
  /** The profile shown first, rather than the one shown last. */
  profile?: string;
  /** Told once a change to the profiles is kept. */
  changed?: () => void;
  /** Told of the profile chosen in the view. */
  chose?: (id: string) => void;
}

export function profilesView(parts: ProfilesParts): HTMLElement {
  const root = element("div", { className: "profiles-view" });
  let catalog: ProfileCatalog | undefined;
  let selected: string | null = parts.profile ?? null;
  let saved: MachineProfile | undefined;
  let fields = profileFields();
  let initial = JSON.stringify(fields);
  let busy = false,
    checking = false,
    generation = 0;
  let pending = "";
  const storage = `adroit.profiles.${parts.key ?? parts.machine}`;
  const remembered = () => {
    try {
      return localStorage.getItem(storage);
    } catch {
      return null;
    }
  };
  const remember = (id: string) => {
    try {
      localStorage.setItem(storage, id);
    } catch {
      /* Storage may be unavailable in a private window. */
    }
  };
  const chooser = element("select", {
    ariaLabel: "Profile",
    className: "launch-input profiles-input",
  });
  const defaults = element("select", {
    ariaLabel: "Default profile",
    className: "launch-input profiles-input",
  });
  const reload = button("Reload profiles", () => void load());
  const fresh = button("New profile", () => choose(null));
  const save = button("Save profile", () => void keep());
  save.classList.add("profiles-primary");
  const remove = button("Delete profile", () => void discard());
  remove.classList.add("profiles-delete");
  const check = button("Check sign-in", () => void status());
  const login = button("Sign in", () => void signIn());
  const problem = element("p", { className: "profiles-problem", role: "alert", hidden: true });
  const changes = element("p", { className: "profiles-hint" });
  const accountState = element(
    "span",
    { className: "profiles-status", role: "status", ariaLabel: "Sign-in status" },
    "Not checked",
  );
  const form = element("div", { className: "profiles-form" });
  const empty = element(
    "p",
    { className: "profiles-hint", hidden: true },
    "No profiles yet. Create a profile to start new sessions.",
  );
  const nativeNote = element("p", { className: "profiles-hint" });
  root.append(
    element(
      "p",
      { className: "profiles-intro" },
      `Profiles run on ${parts.machine}. Changes apply to future launches; existing conversations keep their saved account.`,
    ),
    element("div", { className: "profiles-toolbar" }, label("Profile", chooser), fresh, reload),
    empty,
    form,
    problem,
    element("div", { className: "profiles-save-row" }, changes, remove, save),
    element(
      "section",
      { className: "profiles-section" },
      element("h2", { className: "profiles-heading" }, "Account"),
      element("div", { className: "profiles-account-row" }, accountState, check, login),
      nativeNote,
      element(
        "p",
        { className: "profiles-hint" },
        "Status checks local sign-in state without opening a conversation. Sign in opens the provider's interactive login in a terminal.",
      ),
    ),
    element(
      "section",
      { className: "profiles-section" },
      element("h2", { className: "profiles-heading" }, "Default for agent-started sessions"),
      label("Default profile", defaults),
      element(
        "p",
        { className: "profiles-hint" },
        "Used when an agent starts a session without choosing a profile or agent. Automatic prefers the profile named claude, then the first configured profile.",
      ),
    ),
  );
  const dirty = () => JSON.stringify(fields) !== initial;
  const active = (epoch: number) => root.isConnected && epoch === generation;
  const say = (message = "") => {
    problem.textContent = message;
    problem.hidden = !message;
  };
  const error = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
  function actions() {
    const edited = dirty();
    for (const control of form.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input, select, textarea"))
      control.disabled =
        busy || (control.ariaLabel === "Agent type" && fields.kind === "unsupported");
    chooser.disabled = busy || edited || !catalog?.profiles.length;
    fresh.disabled = busy || edited;
    reload.disabled = busy;
    defaults.disabled = busy || edited || !saved;
    save.disabled =
      busy || fields.kind === "unsupported" || !fields.name.trim() || (!!saved && !edited);
    remove.disabled = busy || edited || !saved;
    const unavailable =
      busy || checking || edited || !saved || (fields.kind !== "claude" && fields.kind !== "codex");
    check.disabled = unavailable;
    login.disabled = unavailable || !parts.openTerminal;
    changes.textContent = busy
      ? pending
      : edited
        ? "Unsaved changes. Save or reload before choosing another profile or checking its account."
        : saved
          ? "Saved settings"
          : "Create a named profile";
    nativeNote.textContent =
      fields.kind === "command"
        ? "Custom ACP commands manage their own sign-in."
        : fields.kind === "unsupported"
          ? "A newer client is needed to edit this profile."
          : fields.kind === "pi" || fields.kind === "opencode"
            ? "Account checks and sign-in are not yet available here for this adapter. It uses its native environment."
            : "These actions use the saved profile on this machine.";
    if (edited || !saved) {
      accountState.textContent = edited ? "Unsaved changes" : "Not checked";
      accountState.dataset.state = "";
    } else if (accountState.textContent === "Unsaved changes")
      accountState.textContent = "Not checked";
  }
  function drawForm() {
    const name = input("Profile name", "name");
    name.readOnly = !!saved;
    const type = element(
      "select",
      { ariaLabel: "Agent type", className: "launch-input profiles-input" },
      element("option", { value: "claude" }, "Claude Code"),
      element("option", { value: "codex" }, "Codex"),
      element("option", { value: "pi" }, "Pi"),
      element("option", { value: "opencode" }, "OpenCode"),
      element("option", { value: "command" }, "Custom ACP command"),
    );
    if (fields.kind === "unsupported")
      type.append(element("option", { value: "unsupported" }, "Unsupported profile type"));
    type.value = fields.kind;
    type.disabled = fields.kind === "unsupported";
    type.onchange = () => {
      fields = { ...profileFields(), name: fields.name, kind: type.value as ProfileFields["kind"] };
      generation++;
      checking = false;
      say();
      drawForm();
      actions();
    };
    form.replaceChildren(
      element(
        "div",
        { className: "profiles-two-fields" },
        label("Profile name", name),
        label("Agent type", type),
      ),
    );
    if (fields.kind === "unsupported") {
      form.append(
        element(
          "pre",
          { className: "profiles-definition" },
          JSON.stringify(saved?.definition, null, 2),
        ),
      );
      return;
    }
    if (fields.kind === "command") {
      form.append(
        label(
          "ACP command",
          area("ACP command", "command"),
          "A JSON array: the program first, then one string per argument. No shell expansion is applied.",
        ),
        label(
          "ACP SDK revision",
          input("ACP SDK revision", "sdk"),
          "The SDK revision used by this command. It must speak ACP v2 on standard input and output.",
        ),
      );
    } else {
      form.append(
        label(
          "Native program",
          input("Native program", "program"),
          "Optional. A program name on PATH or its path, entered literally without shell quoting.",
        ),
        ...(fields.kind === "claude" || fields.kind === "codex"
          ? [
              label(
                "Account directory",
                input("Account directory", "home"),
                "Optional. An absolute path or ~/ path on this machine. Empty uses the provider's normal account.",
              ),
            ]
          : []),
        label(
          "Additional arguments",
          area("Additional arguments", "args"),
          'A JSON array of strings, for example ["--settings", "one value with spaces"]. Each string is one argument; no shell expansion is applied.',
        ),
      );
      const launch = element(
        "div",
        { className: fields.kind === "claude" ? "profiles-two-fields" : "" },
        ...(fields.kind !== "opencode"
          ? [
              label(
                "Initial model",
                input("Initial model", "model"),
                "Optional. The provider's model name; empty uses its default.",
              ),
            ]
          : []),
      );
      if (fields.kind === "claude")
        launch.append(
          label(
            "Permission mode",
            input("Permission mode", "permissionMode"),
            "Optional. Claude Code's native mode; empty uses its default.",
          ),
        );
      form.append(launch);
    }
  }
  function input(name: string, key: keyof ProfileFields): HTMLInputElement {
    const control = element("input", {
      ariaLabel: name,
      className: "launch-input profiles-input",
      value: fields[key],
      type: "text",
      spellcheck: false,
      autocapitalize: "off",
      autocomplete: "off",
    });
    control.oninput = () => changed(key, control.value);
    return control;
  }
  function area(name: string, key: "args" | "command"): HTMLTextAreaElement {
    const control = element("textarea", {
      ariaLabel: name,
      className: "launch-input profiles-input profiles-argv",
      value: fields[key],
      rows: 3,
      spellcheck: false,
    });
    control.oninput = () => changed(key, control.value);
    return control;
  }
  function changed(key: keyof ProfileFields, value: string) {
    fields = { ...fields, [key]: value };
    generation++;
    checking = false;
    say();
    actions();
  }
  function choose(id: string | null) {
    generation++;
    checking = false;
    saved = catalog?.profiles.find((one) => one.id === id);
    selected = saved?.id ?? null;
    fields = profileFields(saved);
    initial = JSON.stringify(fields);
    chooser.value = selected ?? "";
    if (saved) remember(saved.id);
    say();
    accountState.textContent = fields.kind === "command" ? "Not available" : "Not checked";
    accountState.dataset.state = "";
    drawForm();
    actions();
  }
  function accept(next: ProfileCatalog, id: string | null) {
    catalog = next;
    chooser.replaceChildren(
      ...next.profiles.map((one) => element("option", { value: one.id }, one.id)),
    );
    defaults.replaceChildren(
      element("option", { value: "" }, "Automatic"),
      ...next.profiles.map((one) => element("option", { value: one.id }, one.id)),
    );
    defaults.value = next.default_profile ?? "";
    empty.hidden = next.profiles.length > 0;
    const pick = next.profiles.some((one) => one.id === id) ? id : (next.profiles[0]?.id ?? null);
    choose(pick);
  }
  async function load() {
    const epoch = ++generation;
    busy = true;
    pending = "Reading profiles…";
    checking = false;
    actions();
    say();
    try {
      const reply = await parts.ask({ op: "list" });
      if (!active(epoch)) return;
      if (reply.op !== "listed")
        throw new Error(
          reply.op === "refused" ? reply.reason : "The machine did not list its profiles",
        );
      busy = false;
      accept(reply.catalog, selected ?? remembered());
    } catch (reason) {
      if (active(epoch)) {
        busy = false;
        say(error(reason));
        actions();
      }
    }
  }
  async function edit(change: ProfileEdit, id: string | null) {
    if (!catalog) return;
    const epoch = ++generation;
    busy = true;
    pending = "Saving profile settings…";
    checking = false;
    actions();
    say();
    try {
      const reply = await parts.ask({ op: "edit", revision: catalog.revision, change });
      if (!active(epoch)) return;
      if (reply.op !== "listed")
        throw new Error(
          reply.op === "refused" ? reply.reason : "The machine did not save the profiles",
        );
      busy = false;
      accept(reply.catalog, id);
      parts.changed?.();
    } catch (reason) {
      if (active(epoch)) {
        busy = false;
        if (change.kind === "default") defaults.value = catalog.default_profile ?? "";
        say(error(reason));
        actions();
      }
    }
  }
  async function keep() {
    if (!saved && catalog?.profiles.some((profile) => profile.id === fields.name)) {
      say("A profile with that name already exists. Choose it to edit, or use another name.");
      return;
    }
    const parsed = profileDefinition(fields, saved?.definition);
    if ("problem" in parsed) {
      say(parsed.problem);
      return;
    }
    await edit({ kind: "save", id: fields.name, definition: parsed.definition }, fields.name);
  }
  async function discard() {
    if (saved) await edit({ kind: "remove", id: saved.id }, null);
  }
  async function status() {
    if (!saved || dirty() || (fields.kind !== "claude" && fields.kind !== "codex")) return;
    const profile = saved;
    const epoch = ++generation;
    checking = true;
    actions();
    accountState.textContent = "Checking…";
    accountState.dataset.state = "";
    try {
      const reply = await parts.ask({
        op: "status",
        profile: profile.id,
        revision: profile.revision,
      });
      if (!active(epoch)) return;
      if (reply.op !== "status" || reply.profile !== profile.id)
        throw new Error(
          reply.op === "refused" ? reply.reason : "The machine did not report sign-in state",
        );
      accountState.textContent = signInLabel(reply.status);
      accountState.dataset.state = typeof reply.status === "string" ? reply.status : "unknown";
    } catch (reason) {
      if (active(epoch)) {
        accountState.textContent = "Unknown";
        accountState.dataset.state = "unknown";
        say(error(reason));
      }
    } finally {
      if (active(epoch)) {
        checking = false;
        actions();
      }
    }
  }
  async function signIn() {
    if (!saved || dirty()) return;
    const epoch = ++generation;
    busy = true;
    pending = "Opening sign-in terminal…";
    checking = false;
    actions();
    say();
    try {
      const reply = await parts.ask({
        op: "login",
        profile: saved.id,
        revision: saved.revision,
        cols: 80,
        rows: 24,
      });
      if (!active(epoch)) return;
      if (reply.op !== "login")
        throw new Error(
          reply.op === "refused" ? reply.reason : "The machine did not open a login terminal",
        );
      busy = false;
      actions();
      parts.openTerminal?.(reply.terminal);
    } catch (reason) {
      if (active(epoch)) {
        busy = false;
        say(error(reason));
        actions();
      }
    }
  }
  chooser.onchange = () => {
    choose(chooser.value);
    parts.chose?.(chooser.value);
  };
  defaults.onchange = () =>
    void edit({ kind: "default", profile: defaults.value || null }, selected);
  drawForm();
  actions();
  void load();
  return root;
}

function button(text: string, run: () => void): HTMLButtonElement {
  return element("button", { type: "button", className: "profiles-button", onclick: run }, text);
}
function label(text: string, control: HTMLElement, help?: string): HTMLLabelElement {
  return element(
    "label",
    { className: "profiles-field" },
    element("span", { className: "profiles-field-name" }, text),
    control,
    ...(help ? [element("span", { className: "profiles-hint" }, help)] : []),
  );
}
