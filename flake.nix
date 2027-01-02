{
  description = "Drive any coding agent over ACP, from the desktop or a browser, a phone's included";

  # What releases are built into.
  nixConfig = {
    extra-substituters = [ "https://adroit.cachix.org" ];
    extra-trusted-public-keys = [ "adroit.cachix.org-1:fWcTwjPH//igrya2gumlBcKRSzhRr3p4JqHAsFL8N9Y=" ];
  };

  inputs = {
    nixpkgs.url = "https://channels.nixos.org/nixos-unstable/nixexprs.tar.xz";
    rust-overlay = {
      url = "git+https://github.com/oxalica/rust-overlay?shallow=1";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    crane.url = "github:ipetkov/crane";
    nix-github-release = {
      url = "github:lambdalisue/nix-github-release/v0.1.3";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      rust-overlay,
      crane,
      nix-github-release,
      ...
    }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f system);
      pkgsFor =
        system:
        import nixpkgs {
          inherit system;
          overlays = [ (import rust-overlay) ];
        };
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          inherit (pkgs) lib;
          rust = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
          craneLib = (crane.mkLib pkgs).overrideToolchain (_: rust);
          # The tag this flake was fetched at, from VERSION; see
          # github:lambdalisue/nix-github-release.
          version = nix-github-release.lib.version { inherit self; };
          build = {
            pname = "adroit";
            # Cargo.toml's placeholder, so the dependency layer stays cached
            # across releases; the package itself is stamped with the version.
            version = "0.0.0";
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./Cargo.toml
                ./Cargo.lock
                ./crates
              ];
            };
            cargoExtraArgs = "--package adroit";
            strictDeps = true;
            buildInputs = lib.optionals pkgs.stdenv.hostPlatform.isDarwin [ pkgs.libiconv ];
            # The tests run in CI and with `just test`.
            doCheck = false;
          };
          # The page's parts in WebAssembly, as `just wasm` builds them.
          wasm =
            let
              parts = build // {
                pname = "adroit-wasm";
                src = lib.fileset.toSource {
                  root = ./.;
                  fileset = lib.fileset.unions [
                    ./Cargo.toml
                    ./Cargo.lock
                    ./crates
                    # Read by crates/term-view/build.rs.
                    ./packages/term/fonts
                  ];
                };
                cargoExtraArgs = "--package adroit-link-web --package adroit-term-view --target wasm32-unknown-unknown";
              };
            in
            craneLib.buildPackage (
              parts
              // {
                cargoArtifacts = craneLib.buildDepsOnly parts;
                doNotPostBuildInstallCargoBinaries = true;
                installPhaseCommand = ''
                  install -Dm644 -t "$out" target/wasm32-unknown-unknown/release/adroit_{link_web,term_view}.wasm
                '';
                dontFixup = true;
              }
            );
          # What bun.lock pins, for every platform so that one hash holds on
          # each. When bun.lock changes, the build fails and tells the new one.
          nodeModules = pkgs.stdenvNoCC.mkDerivation {
            pname = "adroit-node-modules";
            version = "0.0.0";
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./bun.lock
                (lib.fileset.fileFilter (file: file.name == "package.json") ./packages)
              ];
            };
            nativeBuildInputs = [ pkgs.bun ];
            buildPhase = ''
              export HOME=$TMPDIR
              bun install --frozen-lockfile --ignore-scripts --no-progress --os='*' --cpu='*' --libc='*'
            '';
            installPhase = ''
              mkdir "$out"
              cp -R --parents node_modules packages/*/node_modules "$out"
            '';
            # Rewriting what it holds would tie it to this build's store.
            dontFixup = true;
            outputHashMode = "recursive";
            outputHash = "sha256-cP75ad3xUANVQzbU3i+xPjBNlKQU5Zvj5D7LJ09SmbI=";
          };
          # The page the program carries, as `just page` builds it.
          page = pkgs.stdenvNoCC.mkDerivation {
            pname = "adroit-page";
            version = "0.0.0";
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./tsconfig.json
                ./assets
                ./packages
              ];
            };
            nativeBuildInputs = [
              pkgs.bun
              pkgs.wasm-bindgen-cli
            ];
            # The bundler is a prebuilt library that looks for the compiler's.
            LD_LIBRARY_PATH = lib.optionalString pkgs.stdenv.hostPlatform.isLinux (
              lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ]
            );
            buildPhase = ''
              export HOME=$TMPDIR
              cp -R --no-preserve=mode ${nodeModules}/. .
              wasm-bindgen --target web --out-dir packages/link/wasm ${wasm}/adroit_link_web.wasm
              wasm-bindgen --target web --out-dir packages/term/wasm ${wasm}/adroit_term_view.wasm
              bun --bun node_modules/vite/bin/vite.js build --config packages/web/vite.config.ts --logLevel warn
            '';
            installPhase = ''
              cp -R packages/web/dist "$out"
            '';
          };
          adroit = craneLib.buildPackage (
            nix-github-release.lib.stampCargo { inherit pkgs version; } (
              build
              // {
                cargoArtifacts = craneLib.buildDepsOnly build;
                # Where crates/adroit/build.rs looks for it.
                preBuild = ''
                  mkdir -p packages/web
                  cp -R --no-preserve=mode ${page} packages/web/dist
                '';
              }
            )
          );
        in
        {
          inherit adroit;
          default = adroit;
        }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          rust = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
          # Only Chromium: the page's stories are looked at in it alone.
          browsers = pkgs.playwright-driver.browsers.override {
            withFirefox = false;
            withWebkit = false;
            withFfmpeg = false;
          };
        in
        rec {
          # Cross-link Darwin code on Linux; the SDK is a build input only.
          cross = pkgs.mkShell {
            packages = [
              (rust.override {
                targets = [
                  "aarch64-apple-darwin"
                  "wasm32-unknown-unknown"
                ];
              })
              pkgs.just
              pkgs.bun
              pkgs.wasm-bindgen-cli
            ];
            # Clang and LLD rather than Zig, which links for the oldest macOS it
            # supports itself whatever is asked for here.
            MACOSX_DEPLOYMENT_TARGET = "11.0";
            CC_aarch64_apple_darwin = "${pkgs.llvmPackages.clang-unwrapped}/bin/clang";
            AR_aarch64_apple_darwin = "${pkgs.llvmPackages.llvm}/bin/llvm-ar";
            CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER = "${pkgs.llvmPackages.clang-unwrapped}/bin/clang";
            CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS = toString [
              "-Clink-arg=--target=arm64-apple-macos"
              "-Clink-arg=-fuse-ld=lld"
              "-Clink-arg=--ld-path=${pkgs.llvmPackages.lld}/bin/ld64.lld"
            ];
            SDKROOT = pkgs.runCommand "macos-sdk-26.1" { } ''
              mkdir -p "$out"
              tar -xJf ${
                pkgs.fetchurl {
                  url = "https://github.com/joseluisq/macosx-sdks/releases/download/26.1/MacOSX26.1.sdk.tar.xz";
                  sha256 = "beee7212d265a6d2867d0236cc069314b38d5fb3486a6515734e76fa210c784c";
                }
              } -C "$out" --strip-components=1
            '';
          };
          default = pkgs.mkShell {
            packages = [
              rust
              pkgs.just
              pkgs.git
              pkgs.jujutsu
              pkgs.nixfmt
              # Stands in for the filters of `gh` in the tests of scripts.
              pkgs.jq
              # Makes the certificate the check of web page tabs serves HTTPS with.
              pkgs.openssl
              # The TypeScript packages: installed, and every tool of theirs run,
              # with Bun.
              pkgs.bun
              # Binds the browser build of Adroit Link for JavaScript; its version
              # is the one Cargo.toml pins wasm-bindgen to.
              pkgs.wasm-bindgen-cli
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
              pkgs.libiconv
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.pkg-config ];
            # The desktop app draws its page with WebKitGTK on Linux.
            buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.gtk3
              pkgs.webkitgtk_4_1
              pkgs.libsoup_3
              pkgs.glib
              pkgs.librsvg
            ];
            # Playwright drives the Chromium built here rather than one it
            # downloads, so the npm `playwright` must be the driver's version;
            # `just playwright-pin` fails when the two drift apart.
            PLAYWRIGHT_BROWSERS_PATH = browsers;
            PLAYWRIGHT_DRIVER_VERSION = pkgs.playwright-driver.version;
            FONTCONFIG_FILE = pkgs.makeFontsConf {
              fontDirectories = [
                pkgs.noto-fonts
                pkgs.noto-fonts-cjk-sans
                pkgs.noto-fonts-color-emoji
              ];
            };
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
          };
        }
      );

      formatter = forAllSystems (system: nixpkgs.legacyPackages.${system}.nixfmt);
    };
}
