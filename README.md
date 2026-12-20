<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/adroit-logo-horizontal-light.svg">
    <img src="assets/logo/adroit-logo-horizontal.svg" alt="Adroit" width="360">
  </picture>
</p>

# next-Adroit

Drive any coding agent over ACP, from the desktop, a browser or an iPhone.

This is the rebuild of [Adroit](https://github.com/adroit-app/Adroit) on the
Agent Client Protocol. It is not usable yet; the current Adroit stays the one
to use until this repository takes its name.

## Development

Enter the development shell with `nix develop` (or copy `.envrc.sample` to
`.envrc` and `direnv allow`), then:

```sh
just install  # the TypeScript dependencies
just fmt      # format every source
just ci       # everything CI runs: format check, lint, types, tests
just app      # the desktop app, bundled with the server it starts
just ios --no-sign  # the iOS app, unsigned (macOS with Xcode)
```

### CI platforms

Routine CI runs on Linux. It also compiles and links macOS-native Rust binaries
and tests on Linux with `nix develop .#cross -c just darwin`; this does not
run the resulting programs. The cross shell pins Zig through nixpkgs and a
checksum-verified macOS SDK, with macOS 11 as the deployment target.

Use the **Native verification** workflow on the intended branch to run the
macOS tests, desktop bundle and unsigned iOS build. There is no scheduled native build. Run it before releasing
changes that need native execution coverage; a Linux cross-build cannot
verify AppKit, system integration or runtime behavior.

Routine bundles cover both Linux architectures. Release desktop bundles
still include the signed macOS DMG. Darwin Nix builds are available through
the native workflow.

### Releasing

Run the **Native verification** workflow on main first: pull requests do not
build the macOS disk image. Then write the notes and publish a GitHub release
with a new tag `vX.Y.Z` on main; a tag such as `v0.1.0-rc.1`, marked as a
pre-release, tries the whole path out.

The release workflow stamps that version over the manifests' `0.0.0`, bundles
the desktop app for macOS (Apple silicon) and Linux (x86_64 and aarch64), and
attaches the packages with their checksums once all of them are built. The
release has no assets until then. Nothing is committed for a release: the tag
is the only record of the version.

The macOS app is signed by the identity "Adroit Release", from the secrets
`MACOS_SIGNING_P12` (the certificate and its key, in base64) and
`MACOS_SIGNING_PASSWORD` of the repository's environment `release`, which have
to be there before the first release.

The design lives in [docs/concept.md](docs/concept.md), the decisions behind it
in [docs/adr/](docs/adr/), and the behaviour it promises in
[docs/spec/](docs/spec/).

## License

MIT. See [LICENSE](LICENSE).
