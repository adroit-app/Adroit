// The prompts of a conversation, in the details: a table of its contents that
// says what came of each, and leads to it.

import { formatElapsed, isLong, linkTarget } from "@adroit-app/chat-core";
import type { Files } from "@arto-app/markdown/wasm";
import { type AskedPrompt, type ChangedFile, patchLines } from "./asked-prompts.ts";
import {
  chips,
  DetailRows,
  findField,
  type KeyedRow,
  moreAct,
  openHeading,
  type RowAct,
  type RowShown,
} from "./detail-rows.ts";
import type { DetailView } from "./details.ts";
import { diffLines } from "./diff-lines.ts";
import { askedWhere, element, type OpenWhere, shiftSelectsNothing } from "./dom.ts";
import { keepLinksInView } from "./markdown.ts";
import { type Drawing, drawnMarkdown } from "./markdown-view.ts";
import { formatWhen } from "./when.ts";

/** What can be done with a prompt from here; each is absent where it cannot be. */
export interface PromptReach {
  /** Shows an entry in the conversation. */
  entry?(id: string): void;
  /** Puts the prompt in the composer, to change and send again. */
  readonly edit?: ((prompt: AskedPrompt) => void) | undefined;
  /** Starts a new session's draft with the prompt. */
  anew?(prompt: AskedPrompt): void;
  /** Opens a file it changed, or one its words lead to. */
  file?(path: string, where: OpenWhere): void;
  /** The images its words may name, given anew to `arrived` as they are read. */
  images?(arrived: (files: Files) => void): Files;
}

export interface PromptsView extends DetailView {
  update(prompts: readonly AskedPrompt[]): void;
  /** Marks the prompt whose part of the conversation is being read. */
  reading(id: string | null): void;
}

const SHOWN = ["All", "Changed files", "Failed"] as const;
/** With fewer prompts than this, there is nothing to narrow. */
const MANY = 4;

const MARKS: Readonly<
  Record<NonNullable<AskedPrompt["outcome"]>, Pick<RowShown, "mark" | "tone">>
> = {
  running: { mark: "loader", tone: "run" },
  ended: { mark: "circle-check", tone: "done" },
  cancelled: { mark: "player-stop", tone: "wait" },
  failed: { mark: "x", tone: "fail" },
};

/**
 * `folder` is what the paths of changed files are said within, and `cwd` where
 * the conversation's own paths start.
 */
export function promptsView(folder: string, cwd: string, reach: PromptReach): PromptsView {
  let prompts: readonly AskedPrompt[] = [];
  let read: string | null = null;
  let filter: (typeof SHOWN)[number] = "All";
  let typed = "";
  let shown = false;
  let clock: ReturnType<typeof setInterval> | undefined;
  const controls = element(
    "div",
    {},
    findField("Find in prompts", (text) => {
      typed = text;
      draw();
    }),
    chips(SHOWN, (name) => {
      filter = name;
      draw();
    }),
  );
  const rows = new DetailRows();
  const note = element("p", { className: "detail-note", role: "status", hidden: true });
  const panel = element("div", { className: "detail-panel prompts" }, controls, rows.element, note);

  const wanted = (one: AskedPrompt) =>
    (filter !== "Changed files" || one.files.length > 0) &&
    (filter !== "Failed" || one.outcome === "failed") &&
    one.text.toLowerCase().includes(typed);

  const toEntry = (id: string): RowAct[] =>
    reach.entry
      ? [{ icon: "message", title: "Show in the conversation", run: () => reach.entry?.(id) }]
      : [];

  const fileRow = (file: ChangedFile): KeyedRow => {
    const path = file.path.startsWith(`${folder}/`)
      ? file.path.slice(folder.length + 1)
      : file.path;
    const changed = (sign: string, count: number | null) =>
      count ? [{ text: `${sign}${count}`, tone: sign === "+" ? "done" : "fail" } as const] : [];
    return {
      key: file.path,
      shown: {
        mark: "file-diff",
        title: path,
        mono: true,
        end: [...changed("+", file.added), ...changed("−", file.removed)],
        acts: [
          ...toEntry(file.entry),
          ...(reach.file
            ? [
                {
                  icon: "arrow-up-right",
                  title: "Open the file",
                  run: (_button: HTMLElement, where: OpenWhere) => reach.file?.(file.path, where),
                } as const,
              ]
            : []),
        ],
        ...(file.patches.length > 0
          ? {
              opens: {
                content: file.patches.join("\n"),
                draw: () => [diffLines(file.patches.flatMap(patchLines))],
              },
            }
          : { press: () => reach.entry?.(file.entry) }),
      },
    };
  };

  let files: Files | undefined;
  const drawn = new Set<WeakRef<ReturnType<typeof drawnMarkdown>>>();
  const host = () => ({
    basePath: `${cwd.replace(/\/$/, "")}/.chat.md`,
    files: files ?? null,
  });

  const written = (markdown: string, drawing: Drawing): HTMLElement => {
    files ??= reach.images?.((now) => {
      files = now;
      for (const one of drawn) {
        const view = one.deref();
        if (view) view.host = host();
        else drawn.delete(one);
      }
    });
    const view = drawnMarkdown(markdown, drawing);
    view.host = host();
    drawn.add(new WeakRef(view));
    const box = element("div", { className: "detail-clipped detail-markdown" }, view);
    keepLinksInView(box);
    shiftSelectsNothing(box, "[data-md-link]");
    box.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      // The renderer draws a link to a file as a span that names it.
      const href = event.target
        .closest("[data-md-link]")
        ?.getAttribute("data-md-link")
        ?.replace(/#.*/, "");
      const target = href ? linkTarget(href, cwd) : null;
      if (target?.type === "location")
        reach.file?.(target.location.absolutePath ?? target.location.path, askedWhere(event));
    });
    return box;
  };

  const opened = (one: AskedPrompt): Node[] => {
    const files = new DetailRows();
    files.draw(one.files.map(fileRow));
    return [
      ...(isLong(one.text) || one.text.includes("\n")
        ? [openHeading("Asked"), written(one.text.trim(), { lineBreaks: true })]
        : []),
      ...(one.answer === null
        ? []
        : [openHeading("Answered"), written(one.answer, { streaming: one.outcome === "running" })]),
      ...(one.files.length === 0 ? [] : [openHeading("Changed"), files.element]),
    ];
  };

  const row = (one: AskedPrompt): KeyedRow => {
    const { edit, anew } = reach;
    const content = JSON.stringify([one.answer, one.outcome === "running", one.files]);
    const holds = one.answer !== null || one.files.length > 0 || one.text.includes("\n");
    const { mark, tone } = one.outcome
      ? MARKS[one.outcome]
      : ({ mark: "circle", tone: undefined } as const);
    return {
      key: one.id,
      shown: {
        mark,
        ...(tone ? { tone } : {}),
        title: one.text.replace(/\s+/g, " ").trim() || (one.images.length > 0 ? "An image" : "…"),
        two: true,
        says: came(one, Date.now()),
        end: [
          ...(one.images.length > 0 ? [{ icon: "photo", title: "With an image" } as const] : []),
          ...(one.files.length > 0
            ? [`${one.files.length} ${one.files.length === 1 ? "file" : "files"}`]
            : []),
        ],
        acts: [
          ...toEntry(one.id),
          ...(edit
            ? [{ icon: "pencil", title: "Edit and send again", run: () => edit(one) } as const]
            : []),
          moreAct(() => [
            {
              label: "Copy",
              icon: "copy",
              run: () => void navigator.clipboard.writeText(one.text),
            },
            ...(anew
              ? [
                  {
                    label: "Use in a new session",
                    icon: "message-plus",
                    run: () => anew(one),
                  } as const,
                ]
              : []),
          ]),
        ],
        reading: one.id === read,
        ...(holds
          ? { opens: { content, draw: () => opened(one) } }
          : { press: () => reach.entry?.(one.id) }),
      },
    };
  };

  const draw = () => {
    panel.dataset.count = String(prompts.length);
    controls.hidden = prompts.length < MANY;
    if (!shown) return;
    const found = controls.hidden ? prompts : prompts.filter(wanted);
    rows.draw(found.map(row).reverse());
    note.hidden = found.length > 0;
    note.textContent = prompts.length === 0 ? "Nothing asked yet." : "No prompt here is like that.";
  };
  return {
    element: panel,
    update(now) {
      prompts = now;
      draw();
    },
    reading(id) {
      if (read === id) return;
      read = id;
      draw();
    },
    show() {
      panel.hidden = false;
      shown = true;
      clock ??= setInterval(draw, 10_000);
      draw();
    },
    hide() {
      panel.hidden = true;
      shown = false;
      clearInterval(clock);
      clock = undefined;
    },
  };
}

function came(one: AskedPrompt, now: number): string {
  const took = one.took === null ? null : formatElapsed(one.took);
  const after = took === null ? "" : ` after ${took}`;
  const how = {
    running:
      one.startedAt === null ? "working" : `working for ${formatElapsed(now - one.startedAt)}`,
    ended: took,
    cancelled: `you stopped it${after}`,
    failed: `failed${after}${one.failure === null ? "" : `: ${one.failure}`}`,
    // How it ended is not known: an answer says enough for itself.
    none: one.answer === null ? "not answered" : null,
  }[one.outcome ?? "none"];
  return [
    one.at === null ? null : formatWhen(one.at, now),
    one.takenIn ? "added to the work under way" : null,
    one.takenIn && one.outcome === "ended" ? null : how,
  ]
    .filter((said) => said !== null)
    .join(" · ");
}
