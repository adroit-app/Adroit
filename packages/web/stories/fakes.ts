// What the stories show in place of a machine: answers given up front.

import type { Github, GithubReply, Item, Thread } from "../src/github.ts";

const pull: Item = {
  number: 128,
  title: "Keep the sessions' storage within bounds",
  url: "https://github.com/adroit-app/next-Adroit/pull/128",
  author: "alisue",
  draft: false,
  created_at: "2026-12-05T09:12:00Z",
  updated_at: "2026-12-06T22:40:00Z",
  labels: [{ name: "enhancement", color: "a2eeef" }],
  assignees: [],
  pull: {
    head: "sweep-sessions",
    base: "main",
    additions: 214,
    deletions: 12,
    changed_files: 6,
    review: "required",
    requested: ["octocat"],
    checks: { passed: 5, failed: 1, pending: 0, failing: ["ci / test (macos)"] },
  },
};

const issue: Item = {
  number: 97,
  title: "The file view shows Markdown as its source",
  url: "https://github.com/adroit-app/next-Adroit/issues/97",
  author: "octocat",
  draft: false,
  created_at: "2026-11-30T03:00:00Z",
  updated_at: "2026-12-04T11:20:00Z",
  labels: [{ name: "bug", color: "d73a4a" }],
  assignees: ["alisue"],
};

const thread: Thread = {
  item: pull,
  state: "open",
  body: {
    author: "alisue",
    did: "opened",
    at: "2026-12-05T09:12:00Z",
    body: "Every session ever started kept its record for good.\n\n- removes sessions stopped for **30 days**\n- keeps the agent's own record\n",
  },
  said: [
    {
      author: "octocat",
      did: "commented",
      at: "2026-12-06T10:00:00Z",
      body: "Should the days be a setting?",
      on: { path: "crates/server/src/serve.rs", line: 52 },
    },
  ],
  images: [],
  files: [
    {
      path: "crates/sessions/src/sessions.rs",
      status: "modified",
      additions: 120,
      deletions: 4,
      patch:
        "@@ -378,6 +378,10 @@\n     fn forget(&self, id: &str) {\n-        // old\n+        let _ = std::fs::remove_dir_all(self.dir.join(id));\n",
    },
  ],
  checks: [
    { name: "ci / test (macos)", by: "GitHub Actions", outcome: "failed", link: "", said: "" },
    { name: "ci / test (linux)", by: "GitHub Actions", outcome: "passed", link: "", said: "" },
  ],
};

/** A GitHub that answers at once with a pull request and an issue. */
export function fakeGithub(): Github {
  return {
    async ask(request): Promise<GithubReply> {
      if (request.op === "thread") return { op: "thread", thread };
      return {
        op: "listed",
        slug: "adroit-app/next-Adroit",
        items: request.listing === "pulls" ? [pull] : [issue],
      };
    },
    close() {},
  };
}
