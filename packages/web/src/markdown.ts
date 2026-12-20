// Markdown written by anyone, made fit for a renderer that shows HTML as
// written.

/**
 * `markdown` as GitHub shows it, for a renderer that shows HTML as written:
 * comments left out and `<img>` tags made Markdown images. Other HTML is
 * left to be shown as text rather than drawn, since a post is anyone's.
 */
export function readable(markdown: string): string {
  // Code is matched first and kept as written: a fence runs to its closing
  // fence or to the end, a span to the same run of backticks.
  const code = /(^|\n)(```|~~~)[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)|(`+)[^`][\s\S]*?\4/g;
  let shown = "";
  let from = 0;
  for (const kept of markdown.matchAll(code)) {
    shown += html(markdown.slice(from, kept.index)) + kept[0];
    from = kept.index + kept[0].length;
  }
  return shown + html(markdown.slice(from));
}

function html(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/<img\b[^>]*>/gi, (tag) => {
    const attribute = (name: string) =>
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    const src = attribute("src");
    if (src === null) return tag;
    const alt = attribute("alt");
    return `![${alt?.[1] ?? alt?.[2] ?? ""}](${src[1] ?? src[2]})`;
  });
}

/**
 * The id a link `href` leads to within the text it is in; none for a link
 * that leads anywhere else.
 */
export function inPage(href: string | null): string | undefined {
  if (href === null || !href.startsWith("#")) return undefined;
  try {
    return decodeURIComponent(href.slice(1));
  } catch {
    return href.slice(1);
  }
}

/** The place GitHub names a heading of the text `heading` by. */
export function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/**
 * Keeps the links within the Markdown drawn in `view` from changing the
 * page's address, which names what the page shows: each scrolls to its place
 * in the text instead, and one that leads to the web opens beside the page.
 */
export function keepLinksInView(view: HTMLElement): void {
  view.addEventListener("click", (event) => {
    const link = event
      .composedPath()
      .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
    const id = inPage(link?.getAttribute("href") ?? null);
    if (id === undefined) {
      if (link && /^https?:$/.test(link.protocol)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      return;
    }
    event.preventDefault();
    if (id === "") return;
    // Looked for in the text the link is in: two posts may name the same
    // place, as each footnote of its own.
    const root = link?.getRootNode();
    const text = root instanceof ShadowRoot ? root : (link?.closest("adroit-markdown") ?? view);
    // The renderer names no heading, so one is also found by the place
    // GitHub names it by.
    const place =
      text.querySelector(`[id="${CSS.escape(id)}"]`) ??
      [...text.querySelectorAll("h1, h2, h3, h4, h5, h6")].find(
        (heading) => slug(heading.textContent ?? "") === id.toLowerCase(),
      );
    place?.scrollIntoView();
  });
}
