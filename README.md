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

The design lives in [docs/concept.md](docs/concept.md), the decisions behind it
in [docs/adr/](docs/adr/), and the behaviour it promises in
[docs/spec/](docs/spec/).

## License

MIT. See [LICENSE](LICENSE).
