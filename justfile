# Run `nix develop` (or use direnv) first so every tool is on PATH.

set shell := ["bash", "-euo", "pipefail", "-c"]

# List the recipes.
default:
    @just --list

# Install the dependencies the lockfile pins.
install:
    bun install --frozen-lockfile

# Format every source.
fmt:
    cargo fmt --all
    bunx biome format --write .
    nixfmt flake.nix

# Check formatting without changing files.
fmt-check:
    cargo fmt --all --check
    bunx biome format .
    nixfmt --check flake.nix

# Lint with every warning as an error.
lint:
    cargo clippy --workspace --all-targets -- -D warnings
    cargo clippy -p adroit-link-web -p adroit-link --no-default-features --target wasm32-unknown-unknown -- -D warnings
    cargo clippy -p adroit-link --no-default-features --all-targets -- -D warnings
    bunx biome lint --error-on-warnings .

# Build Adroit Link for the browser into packages/link/wasm.
wasm:
    cargo build -p adroit-link-web --target wasm32-unknown-unknown --release
    wasm-bindgen --target web --out-dir packages/link/wasm \
        target/wasm32-unknown-unknown/release/adroit_link_web.wasm

# Build the browser page `adroit-next serve --page packages/web/dist` serves.
page: wasm
    bunx vite build --config packages/web/vite.config.ts --logLevel warn

# Type-check the TypeScript packages and the configs.
typecheck: wasm
    bunx tsc --noEmit -p .

# Run the tests.
test: wasm
    cargo test --workspace
    bunx vitest run

# Stamp a copy of the manifests the way a release does, so a placeholder the
# release workflow would no longer find fails here, on every OS.
stamp-check:
    tmp=$(mktemp -d) && cp Cargo.toml Cargo.lock "$tmp" && perl scripts/stamp-version.pl 0.0.0-ci "$tmp"

# Everything CI runs.
ci: install fmt-check lint typecheck test stamp-check
