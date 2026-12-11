// A keys.toml written again after an edit: changed line by line where the
// file writes a binding to a line, so its comments and order stay.

import { type KeyFile, keyFile, sequence } from "./keys.ts";
import { PLACES, type Place } from "./keys-model.ts";

type Changes = KeyFile["global"];

const KEY = String.raw`[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*'`;
const STRING = String.raw`"(?:[^"\\]|\\.)*"|'[^']*'`;
const HEADER = new RegExp(String.raw`^\s*\[\s*(${KEY})\s*\]\s*(?:#.*)?$`);
const ENTRY = new RegExp(String.raw`^(\s*)(${KEY})(\s*=\s*)(${STRING})(\s*(?:#.*)?)$`);
const BLANK = /^\s*(?:#.*)?$/;

function unquoted(written: string): string {
  if (written.startsWith("'")) return written.slice(1, -1);
  if (written.startsWith('"')) return JSON.parse(written) as string;
  return written;
}

function quoted(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function line(keys: string, action: string): string {
  return `${quoted(keys)} = ${JSON.stringify(action)}`;
}

function changesOf(file: KeyFile, place: Place): Changes {
  return (place === "global" ? file.global : file.areas[place]) ?? {};
}

function told(file: KeyFile): string {
  return JSON.stringify(
    PLACES.map((place) => [place, Object.entries(changesOf(file, place)).sort()]),
  );
}

/** `file` written from nothing, a table to each place it changes. */
function written(file: KeyFile): string {
  return PLACES.flatMap((place) => {
    const entries = Object.entries(changesOf(file, place));
    return entries.length === 0
      ? []
      : [`[${place}]\n${entries.map(([keys, action]) => `${line(keys, action)}\n`).join("")}`];
  }).join("\n");
}

interface Table {
  place: Place;
  /** The line after which a new binding goes: the table's last, or its header. */
  last: number;
}

/** `text` edited, line by line, to `file`; undefined when it is not written so. */
function edited(text: string, file: KeyFile): string | undefined {
  const lines = text.split("\n");
  const ending = lines.at(-1) === "" ? lines.pop() : undefined;
  const out: (string | undefined)[] = [];
  const tables: Table[] = [];
  const left = new Map(PLACES.map((place) => [place, { ...changesOf(file, place) }]));
  let table: Table | undefined;
  for (const one of lines) {
    const header = HEADER.exec(one);
    if (header) {
      const name = unquoted(header[1] ?? "");
      const place = PLACES.find((it) => it === name);
      if (place === undefined || tables.some((it) => it.place === place)) return undefined;
      table = { place, last: out.length };
      tables.push(table);
      out.push(one);
      continue;
    }
    const entry = ENTRY.exec(one);
    if (entry) {
      if (table === undefined) return undefined;
      const [, indent, writtenKeys = "", equals, , rest] = entry;
      const keys = sequence(unquoted(writtenKeys));
      const wanted = left.get(table.place);
      const action = wanted?.[keys];
      if (wanted === undefined || action === undefined) {
        out.push(undefined);
        continue;
      }
      delete wanted[keys];
      table.last = out.length;
      out.push(`${indent}${writtenKeys}${equals}${JSON.stringify(action)}${rest}`);
      continue;
    }
    if (!BLANK.test(one)) return undefined;
    out.push(one);
  }
  const added = new Map<number, string[]>();
  for (const { place, last } of tables) {
    const entries = Object.entries(left.get(place) ?? {});
    added.set(
      last,
      entries.map(([keys, action]) => line(keys, action)),
    );
    left.delete(place);
  }
  const kept = out.flatMap((one, at) =>
    one === undefined ? (added.get(at) ?? []) : [one, ...(added.get(at) ?? [])],
  );
  let result = kept.length === 0 ? "" : `${kept.join("\n")}${ending === undefined ? "" : "\n"}`;
  const rest: KeyFile = {
    global: left.get("global") ?? {},
    areas: Object.fromEntries([...left].filter(([place]) => place !== "global")),
  };
  const fresh = written(rest);
  if (fresh !== "") {
    if (result !== "" && !result.endsWith("\n")) result += "\n";
    if (result !== "" && !result.endsWith("\n\n")) result += "\n";
    result += fresh;
  }
  return result;
}

/**
 * `text`, a keys.toml, written again so it makes the changes `file` makes:
 * each binding's line changed in place, its comments kept, unless the file
 * writes its bindings some other way, when it is written afresh.
 */
export function writtenKeys(text: string, file: KeyFile): string {
  let made: string | undefined;
  try {
    made = edited(text, file);
  } catch {
    made = undefined;
  }
  if (made !== undefined) {
    const read = keyFile(made);
    if (typeof read !== "string" && told(read) === told(file)) return made;
  }
  return written(file);
}
