{
  description = "Drive any coding agent over ACP, from the desktop, a browser or an iPhone";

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
            pname = "adroit-next";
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
            cargoExtraArgs = "--package adroit-next";
            strictDeps = true;
            buildInputs = lib.optionals pkgs.stdenv.hostPlatform.isDarwin [ pkgs.libiconv ];
            # The tests run in CI and with `just test`.
            doCheck = false;
          };
          adroit-next = craneLib.buildPackage (
            nix-github-release.lib.stampCargo { inherit pkgs version; } (
              build // { cargoArtifacts = craneLib.buildDepsOnly build; }
            )
          );
        in
        {
          inherit adroit-next;
          default = adroit-next;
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
              pkgs.cargo-zigbuild
              pkgs.just
              pkgs.bun
              pkgs.wasm-bindgen-cli
            ];
            MACOSX_DEPLOYMENT_TARGET = "11.0";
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
              # The TypeScript packages: installed, and every tool of theirs run,
              # with Bun.
              pkgs.bun
              # Binds the browser build of Adroit Link for JavaScript; its version
              # is the one Cargo.toml pins wasm-bindgen to.
              pkgs.wasm-bindgen-cli
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
              pkgs.libiconv
              # The iOS app's Xcode project is written by `tauri ios init` with them.
              pkgs.xcodegen
              pkgs.cocoapods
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
