# Prettier with the Astro plugin, built reproducibly from ./prettier/pnpm-lock.yaml.
# (prettier-plugin-astro isn't packaged in nixpkgs.)
#
# To update: bump versions in ./prettier/package.json, run `pnpm install --lockfile-only`
# in that directory, set `hash = lib.fakeHash;`, build, and paste the reported hash.
{
  lib,
  stdenvNoCC,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm_12,
  nodejs_24,
  makeWrapper,
}:
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "prettier-with-plugins";
  version = (lib.importJSON ./prettier/package.json).devDependencies.prettier;

  src = ./prettier;

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-gG/T9BchJ6wMpqBWzw9G3mYL6fNXiN3MPAQ03YY8wzs=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
    makeWrapper
  ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib $out/bin
    cp -r node_modules $out/lib/
    # The plugin is passed explicitly, so the project's .prettierrc doesn't need to
    # reference it (and editors without the plugin installed keep working).
    makeWrapper ${lib.getExe nodejs_24} $out/bin/prettier \
      --add-flags $out/lib/node_modules/prettier/bin/prettier.cjs \
      --add-flags "--plugin=$out/lib/node_modules/prettier-plugin-astro/dist/index.js"
    runHook postInstall
  '';

  meta.mainProgram = "prettier";
})
