// A file shown in the page, read through the ticket it is opened with and
// closed with the view.

import { icon } from "./icons.ts";
import { keepLinksInView, readable } from "./markdown.ts";
import { drawnDocument } from "./markdown-view.ts";
import { bindPinch, pinched, type Scales } from "./pinch.ts";
import {
  type ByteChannel,
  dataUrl,
  decodeText,
  drawnText,
  openFile,
  shownAs,
  TEXT_EDITED,
  TEXT_SHOWN,
} from "./opened.ts";

/** How large a file is drawn, beside its own size. */
const SCALES: Scales = { min: 0.75, max: 4 };

export interface FileView {
  readonly element: HTMLElement;
  /** Closes the file and gives up what was made to show it. */
  close(): void;
}

/** An editor the file can go to from its view. */
export interface Editing {
  /** What was typed there and is not saved, drawn in place of what the file holds. */
  typed(): string | undefined;
  /** Told once the file shown is found to be text that can be edited. */
  offer(): void;
}

/**
 * A view of the file `path`, opened on the streams `open` opens; `closed` is
 * told when its close button is pressed. Markdown is drawn with the images
 * within `folder` it names, the file's own folder unless said. With `editing`
 * its source is read in the editor rather than here.
 */
export function fileView(
  open: (name: string) => ByteChannel,
  path: string,
  closed: () => void,
  folder = path.slice(0, path.lastIndexOf("/")) || "/",
  editing?: Editing,
): FileView {
  const element = document.createElement("section");
  element.className = "file-view";
  const title = Object.assign(document.createElement("span"), {
    className: "name",
    textContent: path,
    title: path,
  });
  const close = Object.assign(document.createElement("button"), {
    type: "button",
    className: "close icon-button",
    title: "Close the file",
  });
  close.append(icon("x", 14));
  close.addEventListener("click", closed);
  const header = document.createElement("header");
  header.append(title, close);
  const content = Object.assign(document.createElement("div"), { className: "content" });
  keepLinksInView(content);
  content.append(note("Loading…"));
  bindPinch(content, () => sizing(content));
  element.append(header, content);

  // Aborted when the view closes: the file is closed whether it is still
  // opening or being read.
  const closing = new AbortController();
  let url: string | undefined;
  let shownDocument: { close(): void } | undefined;
  const shown = async () => {
    const file = await openFile(open, path, closing.signal);
    const gone = () => closing.signal.aborted;
    const as = shownAs(file.mimeType, file.size);
    if (as === "none")
      return content.replaceChildren(note(`Not shown: ${file.mimeType}, ${size(file.size)}`));
    const typed = editing?.typed();
    const written = typed === undefined ? undefined : new TextEncoder().encode(typed);
    const total = written?.length ?? file.size;
    const read = async (end: number) => written?.slice(0, end) ?? (await file.read(0, end));
    // What was typed is reached in the editor alone, however long.
    const editable = written !== undefined || file.size <= TEXT_EDITED;
    const offer = () => {
      if (editable) editing?.offer();
    };
    if (as === "text" || as === "markdown") {
      const text = decodeText(await read(Math.min(total, TEXT_SHOWN)));
      if (gone()) return;
      if (text === undefined)
        return content.replaceChildren(note(`Not shown: not text, ${size(file.size)}`));
      offer();
      const pre = Object.assign(document.createElement("pre"), { textContent: text });
      const cut =
        total > TEXT_SHOWN
          ? [note(`Only the first ${size(TEXT_SHOWN)} of ${size(total)} shown`)]
          : [];
      if (as === "text") return content.replaceChildren(pre, ...cut);
      const markdown = drawnDocument(readable(text), path, folder, open);
      shownDocument = markdown;
      const drawn = markdown.element;
      drawn.className = "markdown";
      if (editing && editable) return content.replaceChildren(drawn, ...cut);
      const source = Object.assign(document.createElement("button"), {
        type: "button",
        className: "source",
        textContent: "Source",
      });
      let showingSource = false;
      source.addEventListener("click", () => {
        showingSource = !showingSource;
        source.textContent = showingSource ? "Drawn" : "Source";
        content.replaceChildren(showingSource ? pre : drawn, ...cut);
      });
      header.insertBefore(source, close);
      return content.replaceChildren(drawn, ...cut);
    }
    const bytes = await read(total);
    if (gone()) return;
    if (drawnText(as)) offer();
    if (as === "svg")
      return content.replaceChildren(
        Object.assign(document.createElement("img"), {
          src: dataUrl(file.mimeType, bytes),
          alt: file.name,
        }),
      );
    const blob = new Blob([bytes], { type: file.mimeType });
    if (as === "html") {
      // Of no origin and kept from the page, as the ADR on tickets has it:
      // what an agent wrote may run, but reaches neither the page nor the
      // link.
      const frame = Object.assign(document.createElement("iframe"), { srcdoc: await blob.text() });
      if (gone()) return;
      frame.setAttribute("sandbox", "allow-scripts");
      return content.replaceChildren(frame);
    }
    url = URL.createObjectURL(blob);
    const media =
      as === "image"
        ? Object.assign(document.createElement("img"), { src: url, alt: file.name })
        : as === "pdf"
          ? Object.assign(document.createElement("iframe"), { src: url, title: file.name })
          : Object.assign(document.createElement(as), { src: url, controls: true });
    content.replaceChildren(media);
  };
  shown().catch((error: unknown) => {
    if (!closing.signal.aborted)
      content.replaceChildren(note(error instanceof Error ? error.message : String(error)));
  });
  return {
    element,
    close() {
      closing.abort();
      // Taken down here rather than left to whatever is drawn next: a
      // detached video may play on, and a frame runs until it is removed.
      for (const media of content.querySelectorAll("video, audio")) {
        if (media instanceof HTMLMediaElement) {
          media.pause();
          media.removeAttribute("src");
          media.load();
        }
      }
      content.replaceChildren();
      shownDocument?.close();
      if (url !== undefined) URL.revokeObjectURL(url);
    },
  };
}

/** Sizes what `content` shows, keeping what is between the fingers there. */
function sizing(content: HTMLElement) {
  const drawn = content.querySelector<HTMLElement>(":scope > :is(pre, .markdown, img)");
  if (!drawn) return undefined;
  const from = Number(drawn.dataset.scale ?? 1);
  const width = drawn.offsetWidth / from;
  let held: { across: number; down: number } | undefined;
  return {
    to(factor: number, x: number, y: number) {
      const scale = pinched(from, factor, SCALES);
      const box = drawn.getBoundingClientRect();
      held ??= { across: (x - box.left) / box.width, down: (y - box.top) / box.height };
      drawn.dataset.scale = String(scale);
      if (drawn instanceof HTMLImageElement) {
        drawn.style.maxWidth = "none";
        drawn.style.width = `${width * scale}px`;
      } else drawn.style.setProperty("zoom", String(scale));
      const now = drawn.getBoundingClientRect();
      content.scrollLeft += now.left + now.width * held.across - x;
      content.scrollTop += now.top + now.height * held.down - y;
    },
  };
}

function note(text: string): HTMLElement {
  return Object.assign(document.createElement("p"), { className: "note", textContent: text });
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1 << 20) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1 << 20)).toFixed(1)} MiB`;
}
