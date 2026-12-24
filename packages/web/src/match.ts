// Matching what the picker's field holds against the names of things.

/** Where in a text something matched, from one index to before another. */
export type Range = readonly [from: number, to: number];

/** A text, ready to be matched in any case and width. */
export interface Folded {
  readonly text: string;
  readonly folded: string;
  /** The index in `text` each of `folded` came from, with its end; none where they are the same. */
  readonly at?: readonly number[];
}

/** What a thing is found by. */
export interface Target {
  /** What it is called. */
  readonly name: Folded;
  /** Where it is. */
  readonly path: Folded;
  /** What else it is known by, such as a session's code: matched from its start. */
  readonly also: readonly Folded[];
}

export interface Matched {
  /** Lower is better; comparable only among matches of the same words. */
  readonly cost: number;
  readonly name: readonly Range[];
  readonly path: readonly Range[];
}

const EXACT = 0;
const START = 1;
const WORD = 2;
const INSIDE = 3;
const INITIALS = 4;
const PATH_WORD = 5;
const PATH_INSIDE = 6;

const ASCII = /^[ -~]*$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function folded(text: string): Folded {
  if (ASCII.test(text)) return { text, folded: text.toLowerCase() };
  let made = "";
  const at: number[] = [];
  // Whole graphemes, so that a mark kept apart from its letter joins it.
  for (const { segment, index } of graphemes.segment(text)) {
    const one = segment.normalize("NFKC").toLowerCase();
    for (let n = 0; n < one.length; n++) at.push(index);
    made += one;
  }
  at.push(text.length);
  return { text, folded: made, at };
}

/** The words of `query`, folded as what they are matched against. */
export function wordsOf(query: string): string[] {
  return folded(query.normalize("NFKC")).folded.trim().split(/\s+/).filter(Boolean);
}

const range = ({ at }: Folded, from: number, to: number): Range =>
  at ? [at[from] ?? from, at[to] ?? to] : [from, to];

type Script = "lower" | "upper" | "digit" | "hiragana" | "katakana" | "other" | "none";

function scriptOf(letter: string): Script {
  if (/\p{Lu}/u.test(letter)) return "upper";
  if (/\p{Ll}/u.test(letter)) return "lower";
  if (/\p{N}/u.test(letter)) return "digit";
  if (/\p{Script=Hiragana}/u.test(letter)) return "hiragana";
  if (/[\u30a0-\u30ff\uff66-\uff9f]/u.test(letter)) return "katakana";
  return /\p{L}/u.test(letter) ? "other" : "none";
}

/** Whether a word of `one` starts at the index `at` of its folded text. */
function starts(one: Folded, at: number): boolean {
  const from = one.at?.[at] ?? at;
  const here = scriptOf(String.fromCodePoint(one.text.codePointAt(from) ?? 0));
  if (here === "none") return false;
  if (from === 0) return true;
  const before = scriptOf(one.text[from - 1] ?? "");
  if (before === "none") return true;
  // What follows a capital or a kanji in small letters or hiragana goes on with its word.
  return here !== before && !(before === "upper" && here === "lower") && here !== "hiragana";
}

/** The first place `word` is in `one`, a word's start before the inside of one. */
function find(one: Folded, word: string): { at: number; word: boolean } | undefined {
  const first = one.folded.indexOf(word);
  if (first < 0) return undefined;
  for (let at = first; at >= 0; at = one.folded.indexOf(word, at + 1))
    if (starts(one, at)) return { at, word: true };
  return { at: first, word: false };
}

const kept = new WeakMap<Folded, { letters: string; at: number[] }>();
/** The first letters of the words of `one`, and where each is. */
function initialsOf(one: Folded): { letters: string; at: number[] } {
  const known = kept.get(one);
  if (known) return known;
  const made = { letters: "", at: [] as number[] };
  for (let at = 0; at < one.folded.length; at++) {
    // A grapheme folded to several letters starts at the first alone.
    if (one.at && at > 0 && one.at[at] === one.at[at - 1]) continue;
    if (!starts(one, at)) continue;
    made.letters += one.folded[at];
    made.at.push(at);
  }
  kept.set(one, made);
  return made;
}

function inName(name: Folded, word: string): { cost: number; ranges: Range[] } | undefined {
  const found = find(name, word);
  if (found) {
    const cost = name.folded === word ? EXACT : found.at === 0 ? START : found.word ? WORD : INSIDE;
    return { cost, ranges: [range(name, found.at, found.at + word.length)] };
  }
  if (word.length < 2) return undefined;
  const { letters, at } = initialsOf(name);
  const first = letters.indexOf(word);
  if (first < 0) return undefined;
  return {
    cost: INITIALS,
    ranges: at.slice(first, first + word.length).map((one) => range(name, one, one + 1)),
  };
}

/** How well `words` match `target`, or nothing when one of them is nowhere in it. */
export function matchWords(words: readonly string[], target: Target): Matched | undefined {
  const name: Range[] = [];
  const path: Range[] = [];
  if (words.length === 0) return { cost: 0, name, path };
  const phrase = words.join(" ");
  const whole = words.length > 1 ? target.name.folded.indexOf(phrase) : -1;
  if (whole >= 0) {
    const cost = target.name.folded === phrase ? EXACT : whole === 0 ? START : WORD;
    return { cost, name: [range(target.name, whole, whole + phrase.length)], path };
  }
  let cost = 0;
  for (const word of words) {
    const named = inName(target.name, word);
    const also = target.also.some((one) => one.folded === word)
      ? START
      : target.also.some((one) => one.folded.startsWith(word))
        ? WORD
        : Infinity;
    if (named || also < Infinity) {
      cost += Math.min(named?.cost ?? Infinity, also);
      name.push(...(named?.ranges ?? []));
      continue;
    }
    const within = find(target.path, word);
    if (!within) return undefined;
    cost += within.word ? PATH_WORD : PATH_INSIDE;
    path.push(range(target.path, within.at, within.at + word.length));
  }
  return { cost: cost / words.length, name: joined(name), path: joined(path) };
}

/** Where the start of `text` is one of `words`, as what a thing is also known by is matched. */
export function startOf(words: readonly string[], text: string): Range[] {
  const one = folded(text);
  const longest = words
    .filter((word) => one.folded.startsWith(word))
    .reduce((most, word) => Math.max(most, word.length), 0);
  return longest === 0 ? [] : [range(one, 0, longest)];
}

function joined(ranges: Range[]): Range[] {
  const made: Range[] = [];
  for (const one of ranges.sort((a, b) => a[0] - b[0])) {
    const last = made.at(-1);
    if (last && one[0] < last[1]) made[made.length - 1] = [last[0], Math.max(last[1], one[1])];
    else made.push(one);
  }
  return made;
}
