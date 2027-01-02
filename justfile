# Run `nix develop` (or use direnv) first so every tool is on PATH.

set shell := ["bash", "-euo", "pipefail", "-c"]

# When this run builds, stamped into the page and the server it builds so that a
# window can tell its machine's server is older than it.
built := env("ADROIT_BUILT", `date +%s`)

# List the recipes.
default:
    @just --list

# Install the dependencies the lockfile pins.
install:
    bun install --frozen-lockfile

# Format every source.
fmt:
    cargo fmt --all
    bunx --bun biome format --write .
    nixfmt flake.nix

# Check formatting without changing files.
fmt-check:
    cargo fmt --all --check
    bunx --bun biome format .
    nixfmt --check flake.nix

# Lint with every warning as an error.
# The desktop app builds the page into itself, so the Rust checks need it built.
lint: page
    cargo clippy --workspace --all-targets -- -D warnings
    cargo clippy -p adroit-link-web -p adroit-link -p adroit-term-view --no-default-features --target wasm32-unknown-unknown -- -D warnings
    cargo clippy -p adroit-link --no-default-features --all-targets -- -D warnings
    bunx --bun biome lint --error-on-warnings .

# Build Adroit Link for the browser into packages/link/wasm.
wasm:
    cargo build -p adroit-link-web -p adroit-term-view --target wasm32-unknown-unknown --release
    wasm-bindgen --target web --out-dir packages/link/wasm \
        target/wasm32-unknown-unknown/release/adroit_link_web.wasm
    wasm-bindgen --target web --out-dir packages/term/wasm \
        target/wasm32-unknown-unknown/release/adroit_term_view.wasm

# Build the browser page `adroit serve --page packages/web/dist` serves.
page: wasm
    ADROIT_BUILT={{ built }} bunx --bun vite build --config packages/web/vite.config.ts --logLevel warn

# Type-check the TypeScript packages and the configs.
typecheck: wasm
    bunx --bun tsc --noEmit -p .

# Run the tests.
test: test-rust
    bunx --bun vitest run

# Run the tests of the Rust crates, the ones that differ between systems.
test-rust: page
    cargo test --workspace

# Fail when the npm `playwright` is not the version of the Chromium the dev
# shell carries, which it drives instead of one it downloads.
playwright-pin:
    test "$(bun -p 'require("playwright/package.json").version')" = "$PLAYWRIGHT_DRIVER_VERSION"

# Build the DOM/SVG comparison for browser and native-webview measurements.
terminal-comparison: wasm
    bunx --bun vite build --config packages/term/vite.config.ts --logLevel warn

# Start Storybook to look at the page's views (opens a local port).
storybook:
    bunx --bun storybook dev -c packages/web/.storybook --port 6006

# Build Storybook as static files into dist/storybook.
storybook-build:
    bunx --bun storybook build -c packages/web/.storybook --quiet --output-dir dist/storybook

# Screenshots of every story, or of those whose ids hold one of `stories`, in
# both themes, from the static build opened from disk (no port), into
# dist/shots.
shots *stories: playwright-pin storybook-build
    bun scripts/shots.ts {{ stories }}

# Stamp a copy of the manifests the way a release does, so a placeholder the
# release workflow would no longer find fails here, on every OS.
stamp-check:
    tmp=$(mktemp -d) && cp Cargo.toml Cargo.lock "$tmp" && perl scripts/stamp-version.pl 0.0.0-ci "$tmp"

# Fail when a story cannot be drawn or its play fails, in either theme.
stories-check *stories: playwright-pin storybook-build
    bun scripts/check-stories.ts {{ stories }}

# Check the Details panel's geometry in a real browser, without a server.
details-check: playwright-pin storybook-build
    bun scripts/check-details.ts
    bun scripts/check-focus.ts
    bun scripts/check-scrollbars.ts
    bun scripts/check-key-list.ts
    bun scripts/check-tree-open.ts
    bun scripts/check-answer-keys.ts
    bun scripts/check-settings-editor.ts
    bun scripts/check-mobile.ts
    bun scripts/check-mobile-layout.ts
    bun scripts/check-mobile-workflows.ts
    bun scripts/check-touch.ts
    bun scripts/check-touch-keys.ts
    bun scripts/check-cache.ts
    bun scripts/check-first-prompt.ts
    bun scripts/check-unsettled-prompt.ts
    bun scripts/check-pairing.ts
    bun scripts/check-kept-scroll.ts
    bun scripts/check-panel-width.ts
    bun scripts/check-reactions.ts
    bun scripts/check-terminal-composition.ts
    bun scripts/check-terminal-cursor.ts

# Check web page tabs in a real browser, over a server and a site of their own.
web-pages-check: playwright-pin page
    cargo build --locked -p adroit
    bun scripts/check-web-pages.ts

# The bundling settings are kept out of `tauri.conf.json`, as building the
# app checks every program it bundles is there.
# Bundle the desktop app, with the `adroit` it starts, into target/release/bundle.
app *args: page (bundle args)

# `args` go to `tauri build`, such as `--bundles deb`.
# Bundle the desktop app from the page already built.
bundle *args: && (bundle-with "target/release/adroit" args)
    ADROIT_BUILT={{ built }} cargo build --release --locked -p adroit

# Bundle the desktop app from the page and the `adroit` already built.
bundle-with program *args:
    perl scripts/sidecar.pl {{ program }} crates/desktop-app/binaries
    cd crates/desktop-app && bun x tauri build --config tauri.bundle.json {{ args }}

# Everything CI runs.
ci: install fmt-check lint typecheck test details-check stories-check web-pages-check stamp-check

# Lint and build for macOS what only macOS compiles, on Linux.
# The browser cdylibs are built for a target of their own, not macOS.
darwin: page
    cargo clippy --locked --workspace --all-targets \
        --exclude adroit-link-web --exclude adroit-term-view \
        --target aarch64-apple-darwin -- -D warnings
    cargo build --locked --workspace --all-targets \
        --exclude adroit-link-web --exclude adroit-term-view \
        --target aarch64-apple-darwin

# Cross-build the page and the `adroit` a release bundles for macOS.
darwin-program: page
    ADROIT_BUILT={{ built }} cargo build --release --locked -p adroit \
        --target aarch64-apple-darwin
