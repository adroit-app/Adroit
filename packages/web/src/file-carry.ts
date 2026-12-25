// Copying and moving files from one machine to another: one sends them on its
// `file` stream (crates/protocol/src/file.rs), and what it sends is passed on
// as it comes to the `file` stream the other receives them on.

import { baseName, type Clip } from "./file-operations.ts";
import type { FileReply } from "./folders.ts";
import type { ByteChannel } from "./opened.ts";

export interface CarryChannel extends ByteChannel {
  send(message: Uint8Array): Promise<void>;
}

/** A machine files are carried from or to. */
export interface CarryEnd {
  name: string;
  open(stream: string): CarryChannel;
}

type Failure = { path: string; reason: string };

/**
 * Puts what `clip` holds on the machine `from` into `folder` on `to`, telling
 * `progress` how many bytes went. What is moved goes to the trash of `from`,
 * once `to` said it holds it.
 */
export async function carryFiles(
  from: CarryEnd,
  to: CarryEnd,
  clip: Clip,
  folder: string,
  progress: (bytes: number) => void,
): Promise<FileReply> {
  const byName = new Map<string, string>();
  const skipped: string[] = [];
  for (const path of clip.paths) {
    const name = baseName(path);
    if (byName.has(name)) skipped.push(path);
    else byName.set(name, path);
  }
  const source = (name: string) => byName.get(name) ?? name;

  const receiving = to.open("file");
  const sending = from.open("file");
  try {
    await receiving.sendJson({ op: "receive", folder, names: [...byName.keys()] });
    const ready = await receiving
      .recvJson<FileReply>()
      .catch((error: unknown) => Promise.reject(new Error(`${to.name}: ${text(error)}`)));
    if (ready?.op === "refused") return ready;
    if (ready?.op !== "receiving") throw new Error(`${to.name} did not take the files`);
    const taken = new Set(ready.taken);
    const wanted = [...byName].filter(([name]) => !taken.has(name));
    skipped.push(...ready.taken.map(source));

    const broken =
      wanted.length === 0
        ? undefined
        : await pass(
            sending,
            receiving,
            wanted.map(([, path]) => path),
            ready.stage,
            progress,
          );
    receiving.finish();
    const reply = await receiving.recvJson<FileReply>();
    if (reply?.op === "refused") return reply;
    if (reply?.op !== "transferred") throw new Error(`${to.name} did not say what it took`);

    skipped.push(...reply.skipped.map(source));
    const failed: Failure[] = (reply.failed ?? []).map((one) => ({
      path: source(one.path),
      reason: one.reason,
    }));
    const placed = new Set(reply.paths.map(baseName));
    const told = new Set([...skipped, ...failed.map((one) => one.path)]);
    for (const [name, path] of wanted)
      if (!placed.has(name) && !told.has(path))
        failed.push({ path, reason: broken ?? `${from.name} did not send it` });
    const done = wanted.filter(([name, path]) => placed.has(name) && !told.has(path));
    const kept = clip.moving
      ? await takeAway(
          from,
          done.map(([, path]) => path),
        )
      : [];
    return { op: "transferred", paths: reply.paths, skipped, failed, kept };
  } finally {
    sending.close();
    receiving.close();
  }
}

/** Passes on what `sending` sends of `paths`; why it stopped before its end, if it did. */
async function pass(
  sending: CarryChannel,
  receiving: CarryChannel,
  paths: string[],
  stage: string,
  progress: (bytes: number) => void,
): Promise<string | undefined> {
  let bytes = 0;
  const next = async () => {
    try {
      return { message: await sending.recv() };
    } catch (error) {
      return { broken: text(error) };
    }
  };
  try {
    await sending.sendJson({ op: "send", paths, stage });
    sending.finish();
  } catch (error) {
    return text(error);
  }
  for (;;) {
    const { message, broken } = await next();
    if (broken !== undefined) return broken;
    if (message === undefined) return undefined;
    await receiving.send(message);
    bytes += message.length;
    progress(bytes);
  }
}

/** Trashes `paths`, which another machine holds now; those that stay, and why. */
async function takeAway(from: CarryEnd, paths: string[]): Promise<Failure[]> {
  if (paths.length === 0) return [];
  const all = (reason: string) => paths.map((path) => ({ path, reason }));
  const stream = from.open("file");
  try {
    await stream.sendJson({ op: "trash", paths });
    stream.finish();
    const reply = await stream.recvJson<FileReply>();
    if (reply?.op === "trashed") return reply.failed ?? [];
    return all(reply?.op === "refused" ? reply.reason : `${from.name} did not say what it did`);
  } catch (error) {
    return all(text(error));
  } finally {
    stream.close();
  }
}

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
