// A terminal's program as the Programs page writes it: its command on one
// line, its variables one a line.

/**
 * The words of `line`, split at spaces outside quotes, a backslash keeping
 * the character after it but within single quotes; nothing while a quote or
 * a backslash is left open.
 */
export function commandWords(line: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  let escaped = false;
  for (const char of line) {
    if (escaped) {
      word = (word ?? "") + char;
      escaped = false;
    } else if (char === "\\" && quote !== "'") {
      escaped = true;
      word ??= "";
    } else if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word = (word ?? "") + char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + char;
  }
  if (quote !== undefined || escaped) return undefined;
  if (word !== undefined) words.push(word);
  return words;
}

/** `words` as one line `commandWords` reads back. */
export function commandLine(words: readonly string[]): string {
  return words
    .map((word) =>
      word === "" || /[\s"'\\]/.test(word) ? `"${word.replace(/["\\]/g, "\\$&")}"` : word,
    )
    .join(" ");
}

/** The variables `text` sets, one a line as NAME=value, the value as written; nothing while a line names none. */
export function envLines(text: string): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const at = line.indexOf("=");
    const name = at < 0 ? "" : line.slice(0, at).trim();
    if (name === "") return undefined;
    env[name] = line.slice(at + 1);
  }
  return env;
}

/** `env` one a line, as `envLines` reads it back. */
export function envText(env: Readonly<Record<string, string>>): string {
  return Object.entries(env)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
}
