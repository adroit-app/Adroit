<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/adroit-logo-horizontal-light.svg">
    <img src="assets/logo/adroit-logo-horizontal.svg" alt="Adroit" width="360">
  </picture>
</p>

# Adroit

Drive any coding agent over ACP, from the desktop or a browser, a phone's included.

> [!NOTE]
> Adroit is early: it runs, but expect rough edges and changes.

Claude Code, Codex, Pi and OpenCode sessions stand side by side in one
window, each drawn as a conversation from what its agent reports through the
[Agent Client Protocol](https://agentclientprotocol.com). Sessions run on the
machine they were started on and go on when the window closes; the same Adroit
reaches them from the desktop app, from a browser and from the command line.
[The concept](docs/concept.md) tells who Adroit is for and the ideas behind it.

## Install

Adroit runs the agents installed on your machine, with the logins they have.

On an Apple silicon Mac, with Homebrew:

```sh
brew install --cask adroit-app/tap/adroit
```

Each [release](https://github.com/adroit-app/Adroit/releases) carries the disk
image the cask installs, and deb and rpm packages for Linux on x86_64 and
aarch64. The app is signed by a self-signed certificate, not by an Apple
Developer ID, so a downloaded copy needs its quarantine removed
(`xattr -dr com.apple.quarantine /Applications/Adroit.app`); the cask does
this itself.

The `adroit` program alone, which serves a machine's sessions and its page
without a window, comes with Nix, prebuilt in the `adroit` Cachix cache:

```sh
nix profile install github:adroit-app/Adroit
```

The app offers to start the machine's server as your service. Without the
app, `adroit service enable` does.

### Updating from 0.11 or earlier

Adroit was rebuilt in 0.12. End the sessions of the earlier one before you
update: they ran in its terminals and do not go on. On its first start the new
one keeps the earlier one's folders aside as `adroit-cui`, beside its own
under `~/.config`, `~/.local/state` and `~/.local/share`, and imports nothing
from them. There is no build for Windows.

The earlier source is on the branch
[`previous-cui-base-version`](https://github.com/adroit-app/Adroit/tree/previous-cui-base-version).

## Development

Enter the development shell with `nix develop` (or copy `.envrc.sample` to
`.envrc` and `direnv allow`), then:

```sh
just install  # the TypeScript dependencies
just fmt      # format every source
just ci       # everything CI runs: format check, lint, types, tests
just app      # the desktop app, bundled with the server it starts
```

### CI platforms

Routine CI runs on Linux. It also lints, compiles and links macOS-native Rust binaries
and tests on Linux with `nix develop .#cross -c just darwin`; this does not
run the resulting programs. The cross shell takes Clang and LLD from nixpkgs and a
checksum-verified macOS SDK, with macOS 11 as the deployment target.

Use the **Native verification** workflow on the intended branch to run the
Rust tests on macOS. There is no scheduled native build. Run it before releasing
changes that need native execution coverage; a Linux cross-build cannot
verify AppKit, system integration or runtime behavior. The page and its
TypeScript are checked on Linux alone. The workflow's inputs add the desktop
bundle and the Darwin Nix build.

Routine bundles cover both Linux architectures, and the `adroit` the macOS
bundle carries, which is cross-built on Linux for releases too. A Mac builds
only the desktop app around it, signs both and makes the disk image.

GitHub gives up a macOS job no machine took. The **Rerun** workflow then runs
such jobs of a release or a native verification again, for up to a few hours;
a job that failed on a machine is left as it is.

### Releasing

Run the **Native verification** workflow on main first, with the desktop
bundle when what goes into it or how it is made changed: pull requests do not
build the macOS disk image. Then write the notes and publish a GitHub release
with a new tag `vX.Y.Z` on main; a tag such as `v0.1.0-rc.1`, marked as a
pre-release, tries the whole path out.

The release workflow stamps that version over the manifests' `0.0.0`, bundles
the desktop app for macOS (Apple silicon) and Linux (x86_64 and aarch64), and
attaches the packages with their checksums once all of them are built. The
release has no assets until then. Nothing is committed for a release: the tag
is the only record of the version.

The macOS app is signed by the self-signed identity "Adroit Release", from
the secrets `MACOS_SIGNING_P12` (the certificate and its key, in base64) and
`MACOS_SIGNING_PASSWORD` of the environment `release`. The Homebrew tap's cask
moves to the release once its disk image is attached, and the Nix package is
built into the Cachix cache.

The design lives in [docs/concept.md](docs/concept.md), the decisions behind it
in [docs/adr/](docs/adr/), and the behaviour it promises in
[docs/spec/](docs/spec/).

## License

MIT. See [LICENSE](LICENSE).
