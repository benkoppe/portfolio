{
  description = "Ben's personal website";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-parts.url = "github:hercules-ci/flake-parts";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];

      imports = [ inputs.treefmt-nix.flakeModule ];

      perSystem =
        { pkgs, ... }:
        let
          prettier = pkgs.callPackage ./nix/prettier.nix { };
        in
        {
          packages.prettier = prettier;

          # `nix fmt` formats the whole repo; `nix flake check` verifies it's formatted.
          treefmt = {
            projectRootFile = "flake.nix";

            programs.nixfmt.enable = true;

            settings.formatter.prettier = {
              command = pkgs.lib.getExe prettier;
              options = [ "--write" ];
              includes = [
                "*.astro"
                "*.css"
                "*.js"
                "*.json"
                "*.md"
                "*.mjs"
                "*.ts"
                "*.yaml"
                "*.yml"
              ];
            };

            settings.global.excludes = [
              "pnpm-lock.yaml"
              "**/pnpm-lock.yaml"
              "src/assets/fonts/*"
              ".envrc"
            ];
          };

          devShells.default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_24
              pkgs.pnpm_12
            ];

            shellHook = ''
              [ -d node_modules ] || echo "Run 'pnpm install' to fetch dependencies, then 'pnpm dev'."
            '';
          };
        };
    };
}
