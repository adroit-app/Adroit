// The keys.toml this browser keeps, put over Adroit's bindings.

import { keyFile, useKeyFile } from "./keys.ts";

const KEY = "adroit.keys";
// The last file without a mistake, in force while the one kept has one.
const USED = "adroit.keys.used";

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, text: string): void {
  if (text.trim() === "") localStorage.removeItem(key);
  else localStorage.setItem(key, text);
}

function put(text: string): string | undefined {
  const file = keyFile(text);
  if (typeof file === "string") return file;
  useKeyFile(file);
  return undefined;
}

/** The keys.toml this browser keeps, empty when it keeps none. */
export function keptKeys(): string {
  return read(KEY);
}

/**
 * Keeps `text` and puts its bindings in force, or says what is wrong with it:
 * a file with a mistake is kept as written, and the bindings stay as they were.
 */
export function keepKeys(text: string): string | undefined {
  write(KEY, text);
  const mistake = put(text);
  if (mistake === undefined) write(USED, text);
  return mistake;
}

/** Puts the kept file's bindings in force, or says what is wrong with it. */
export function useKeys(): string | undefined {
  const mistake = put(keptKeys());
  if (mistake !== undefined) put(read(USED));
  return mistake;
}
