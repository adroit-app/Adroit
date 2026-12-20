# Adroit

Drive any coding agent over ACP, from the desktop, a browser or an iPhone.

This repository is `next-Adroit`, the rebuild of Adroit on the Agent Client
Protocol. It becomes `Adroit` once it does everything the current Adroit
does. Until then it runs beside the current Adroit and must not collide with
it: the binary is `adroit-next`, its state lives under `adroit-next`, and it
listens on its own port.

## How it is built

- **Test first.** Red → green → refactor. Write the failing test before the
  code that makes it pass.
- **Each layer holds one thing.** Put a fact in the one layer that owns it,
  and nowhere else.

  | Layer | Holds |
  | --- | --- |
  | `docs/concept.md` | what this is and for whom |
  | `docs/adr/` | one decision and why it was made |
  | `docs/spec/` | the behaviour users and other components can rely on |
  | Tests | the details that pin the behaviour down: rules, boundaries, tables |
  | Code | how it is done |
  | Commits | why a change was made |
  | Comments | why it is not done another way |

  Before writing, fixing or reviewing a record, read `docs/adr/README.md`;
  before writing, fixing or reviewing a spec, read `docs/spec/README.md`.
  Follow their writing order.
- **Dependencies are current.** Before adding or bumping one, look up its
  latest release in the registry. Do not copy a version from memory or from
  another repository.
- **The conversation is ACP.** A session's conversation travels as ACP JSON,
  untyped by this repository. What Adroit types itself is the envelope and
  its own streams (`crates/protocol`). When ACP lacks something, it belongs
  in `adroit-app/acp-adapter` as an extension, not in a local vocabulary.
- **Borrowed parts stay where they live.** The agents are described and
  started by `adroit-app/adroit-chat`, which runs them through
  `adroit-app/acp-adapter`, and the conversation is drawn by adroit-chat.
  What the chat asks of its host (paths, files, the prompt in Neovim,
  signing in) is answered with the adroit-chat crate's own services.
  Each is pinned to a version it released, from crates.io and npm; change it
  there, never with a local copy here.
  Terminals are kept and drawn by felis (`felis-terminal/felis`), pinned by
  revision; felis is not Adroit's, so it is used as it is and never changed.
- **The link's wire is specified.** A change to what Adroit Link puts on the
  wire changes `docs/spec/link.md` and the vectors in the same change. Write
  vectors afresh with
  `ADROIT_LINK_WRITE_VECTORS=1 cargo test -p adroit-link --test conformance`
  only when the spec changed with them.

## Quality gate

Run `just ci` before reporting a change as done. Routine CI runs the same recipe on Linux.
Darwin compilation runs on Linux with `nix develop .#cross -c just darwin`;
macOS execution checks are requested through the Native verification workflow.

## Layout

| Path | What lives there |
| --- | --- |
| `crates/protocol/` | the envelope and the streams Adroit types itself |
| `crates/session-host/` | one running session: its agent, its log, and every client that watches it |
| `crates/term-view/`, `packages/term/` | felis's shadow in a browser worker and the terminal renderers |
| `crates/term/` | the terminal host: the felis daemon that keeps a machine's terminals, and attaching to one |
| `crates/vcs/` | what Adroit reads of and makes in git and jj repositories, and the repositories ghq keeps |
| `crates/github/` | adroit.github: the pull requests and issues open on GitHub of a worktree's repository, read with `gh`, and one read whole with its images, as an extension |
| `crates/extension/` | the extension protocol and manifest, as hosts and extension authors share them |
| `crates/extension-host/` | running the extensions a user turned on: starting each, telling it what windows watch, and keeping what it adds |
| `crates/resources/` | adroit.resources: the machine's processor and memory, as an extension |
| `crates/usage-limits/` | adroit.usage-limits: how much of the usage limits of the agents' accounts is used, read through acp-adapter, as an extension |
| `crates/vcs-provider/` | adroit.git and adroit.jj: version control, provided to the core as extensions |
| `crates/server/` | what a machine serves over Adroit Link: admitting clients, routing each stream they open, and its terminals, kept in its terminal host |
| `crates/sessions/` | the sessions a machine runs, each in a session host of its own: their records, their images, the copies of the program their hosts run from, and reaching one through its host |
| `crates/processes/` | the processes a session's agent started, read from the machine's process table, and stopping one |
| `crates/editors/` | adroit.neovim, adroit.helix, adroit.emacs and adroit.other-editor: the editors files open in, as extensions |
| `crates/files/` | the machine's folders as clients look through them: the `file` stream, and the folders the work stream shows |
| `crates/work/` | the `work` stream: what a window shows of the machine's work, kept current while it is shown |
| `crates/mcp/` | the MCP server each session gives its agent: the tools that reach the machine's other sessions |
| `crates/delegation/` | the correspondence and task plans a machine retains for stable conversations, beyond the lifetime of their hosts |
| `crates/adroit-next/` | the `adroit-next` program: the server, and the session hosts and the terminal host it runs |
| `crates/desktop/` | what the desktop app's shell does for its page: holding Adroit Link to each machine and carrying its streams |
| `crates/desktop-app/` | the desktop app: the page in a Tauri window, with Adroit Link held by its shell |
| `crates/ios-app/` | the iOS app: the page in a Tauri webview, linking to its machine as a browser does |
| `crates/link/` | Adroit Link: keys, transports, the Noise handshake, multiplexed streams, admission, pairing, and finding servers on the local network |
| `crates/link/tests/vectors/` | the link's wire format's fixed vectors |
| `crates/link-web/` | Adroit Link for the browser, built to WebAssembly (`just wasm`) |
| `packages/` | the TypeScript packages: the UI and what it is built from |
| `packages/link/` | Adroit Link for the TypeScript UI, with types, over `crates/link-web` |
| `packages/chat/` | a session's stream as adroit-chat's `ChatConnection` |
| `packages/web/` | the browser page: pairing, the sessions, and a session in `<adroit-chat>` (`just page`) |
| `assets/logo/` | the logo, as `scripts/logo.ts` draws it with the icons of each app |
| `assets/themes/` | the named colour themes Adroit comes with, with their licences |
| `scripts/` | scripts the justfile and the workflows run |
| `docs/` | concept, ADRs, specs |

## Language

- README, docs and commit messages: English
- Code comments, log and error messages: English

## Commits

Scoped Commits:

```
<scope>: <description>

<why this change is needed>
```

- The scope names where the change is, from the table below. Several scopes
  are joined with `, `; a change across the whole tree uses `treewide`.
- The description starts in lower case, has no trailing period, and stays
  within 72 characters.
- The body explains why. The code shows how; the tests show what.
- A release commit is `release: vX.Y.Z`.
- A breaking change says so in the body and carries a `BREAKING CHANGE:`
  trailer.

| Scope | Covers |
| --- | --- |
| `protocol` | `crates/protocol/` |
| `session-host` | `crates/session-host/` |
| `term` | `crates/term/` |
| `term-view` | `crates/term-view/`, `packages/term/` |
| `vcs` | `crates/vcs/` |
| `github` | `crates/github/` |
| `extension` | `crates/extension/` |
| `extension-host` | `crates/extension-host/` |
| `resources` | `crates/resources/` |
| `usage-limits` | `crates/usage-limits/` |
| `vcs-provider` | `crates/vcs-provider/` |
| `server` | `crates/server/` |
| `sessions` | `crates/sessions/` |
| `editors` | `crates/editors/` |
| `files` | `crates/files/` |
| `work` | `crates/work/` |
| `app` | `crates/adroit-next/` |
| `desktop` | `crates/desktop/`, `crates/desktop-app/` |
| `ios` | `crates/ios-app/` |
| `mcp` | `crates/mcp/` |
| `delegation` | `crates/delegation/` |
| `processes` | `crates/processes/` |
| `link` | `crates/link/`, `crates/link-web/`, `packages/link/` |
| `chat` | `packages/chat/` |
| `web` | `packages/web/` |
| `assets` | `assets/` |
| `docs` | `docs/concept.md`, `README.md`, `AGENTS.md`, `LICENSE` |
| `adr` | `docs/adr/` |
| `spec` | `docs/spec/` |
| `ci` | `.github/` |
| `nix` | `flake.nix`, `flake.lock` |
| `tooling` | `justfile`, `Cargo.toml`, `package.json`, `rust-toolchain.toml`, `biome.json`, `tsconfig.json`, `vitest.config.ts`, `scripts/`, `.envrc.sample`, `.gitattributes`, `.gitignore` |
| `deps` | dependency updates |

Add a row when a new area appears.
