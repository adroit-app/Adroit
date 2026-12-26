// Looking through the machine's folders on the `file` stream
// (crates/protocol/src/file.rs), to choose the one a session works in.

/** A presentation group on the machine, independent of version control. */
export interface ScratchPlace {
  root: string;
  directory: string;
  temporary: boolean;
}

export interface Entry {
  name: string;
  directory: boolean;
}

export interface FilePlaces {
  roots: string[];
  folders: string[];
  repositories: string[];
  clones: boolean;
  truncated: boolean;
}

export interface CloneOffer {
  target: string;
  path: string;
}

export type RepositoryChoice =
  | { kind: "query"; title: string; query: string }
  | ({ kind: "clone"; description?: string } & CloneOffer);

export interface RepositoryChoices {
  handled: boolean;
  choices: RepositoryChoice[];
  truncated: boolean;
  problem?: string;
}

export type FileReply =
  | { op: "created"; path: string; directory: boolean }
  | {
      op: "transferred";
      paths: string[];
      skipped: string[];
      failed?: { path: string; reason: string }[];
      /** Those moved to another machine that are still on their own too, and why. */
      kept?: { path: string; reason: string }[];
    }
  | { op: "trashed"; paths: string[]; failed?: { path: string; reason: string }[] }
  | { op: "receiving"; taken: string[]; stage: string }
  | { op: "scratch"; path: string }
  | ({ op: "repository_choices" } & RepositoryChoices)
  | { op: "clone_offer"; repository: CloneOffer | null }
  | { op: "cloning"; terminal: import("./terminals.ts").Terminal }
  | { op: "cloned"; running: boolean; path: string | null }
  | ({ op: "places" } & FilePlaces)
  | { op: "listed"; path: string; parent?: string; entries: Entry[]; truncated: boolean }
  | { op: "repositories"; paths: string[] }
  | { op: "found"; root: string; files: string[]; truncated: boolean }
  | { op: "refused"; reason: string };

/** Lists the folder `path` on the machine, or its user's home folder with none. */
export type ListFolder = (path: string | null, hidden: boolean) => Promise<FileReply>;
