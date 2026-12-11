// The machine's Programs settings: the shell a shell terminal runs and the
// Neovim a Neovim terminal runs, each with its variables, as Adroit's
// Programs page sets them. Each change is kept in the machine's settings file
// as soon as it is made, and terminals started after it take it.

import { element } from "./dom.ts";
import { commandLine, commandWords, envLines, envText } from "./program-text.ts";
import type { Program } from "./settings.ts";
import type { AskSettings } from "./settings-fields.ts";
import {
  said as saidLine,
  settingGroup,
  settingRow,
  settingsNote,
  textArea,
  textField,
} from "./settings-form.ts";
import { asked, keeper, problem } from "./settings-general.ts";

export function programsPage(ask: AskSettings): HTMLElement {
  const body = element("div", { className: "settings-general" }, settingsNote("Reading…"));
  void asked(ask, { op: "machine" }).then((reply) => {
    if (reply.op !== "machine") {
      body.replaceChildren(problem(reply));
      return;
    }
    const keep = keeper(ask);
    body.replaceChildren(
      programGroup("Shell", "shell", reply.settings.shell, keep, {
        command: "The shell a shell terminal runs, with its arguments; empty for your login shell.",
        placeholder: "fish -l",
      }),
      programGroup("Neovim", "neovim", reply.settings.neovim, keep, {
        command:
          "The Neovim a Neovim terminal runs, with its arguments; empty for nvim. It reads your own configuration.",
        placeholder: "nvim",
      }),
    );
  });
  return body;
}

function programGroup(
  title: string,
  key: "shell" | "neovim",
  now: Program,
  keep: ReturnType<typeof keeper>,
  words: { command: string; placeholder: string },
): HTMLElement {
  // What was last kept, and what the page means now: a change sent while
  // another is answered carries that one too.
  let kept = now;
  let wanted = now;
  const commandSaid = saidLine();
  const envSaid = saidLine();
  const save = (
    next: Program,
    control: HTMLInputElement | HTMLTextAreaElement,
    said: HTMLElement,
    back: () => void,
  ) =>
    void keep({ key, value: next }, control, said, back).then((done) => {
      if (done) kept = next;
    });
  const wrong = (said: HTMLElement, text: string) => {
    said.classList.add("wrong");
    said.textContent = text;
  };
  const command = textField({
    value: commandLine(now.command),
    placeholder: words.placeholder,
    mono: true,
    changed: (value) => {
      const parsed = commandWords(value);
      if (parsed === undefined) return wrong(commandSaid, "A quote or a backslash is left open");
      wanted = { ...wanted, command: parsed };
      save(wanted, command, commandSaid, () => {
        wanted = { ...wanted, command: kept.command };
        command.value = commandLine(kept.command);
      });
    },
  });
  const env = textArea({
    value: envText(now.env),
    placeholder: "LANG=en_US.UTF-8",
    mono: true,
    changed: (value) => {
      const parsed = envLines(value);
      if (parsed === undefined) return wrong(envSaid, "Each line is NAME=value");
      wanted = { ...wanted, env: parsed };
      save(wanted, env, envSaid, () => {
        wanted = { ...wanted, env: kept.env };
        env.value = envText(kept.env);
      });
    },
  });
  return settingGroup(
    title,
    settingRow({ label: "Command", hint: words.command, said: commandSaid }, command),
    settingRow(
      {
        label: "Environment",
        hint: "Variables set for it, one a line as NAME=value.",
        said: envSaid,
      },
      env,
    ),
  );
}
