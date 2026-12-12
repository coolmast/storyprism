{
  description = "StoryPrism: travel stories, PDFs and photobooks from PhotoPrism albums";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: rec {
        storyprism = pkgs.callPackage ./nix/package.nix { };
        default = storyprism;
      });

      nixosModules.default = { pkgs, ... }: {
        imports = [ ./nix/module.nix ];
        services.storyprism.package =
          nixpkgs.lib.mkDefault self.packages.${pkgs.stdenv.hostPlatform.system}.storyprism;
      };

      checks = forAll (pkgs: {
        storyprism = self.packages.${pkgs.stdenv.hostPlatform.system}.storyprism;
        module = import ./nix/tests/module.nix { inherit pkgs self; };
      });
    };
}
