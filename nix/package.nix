# StoryPrism as a Nix package: the server (server/), the built editor UI
# (web/dist) and the production node_modules, the same set the Dockerfile's
# runtime stage ships. `storyprism` starts the server; configure it with the
# environment variables from the README (PHOTOPRISM_BASE_URL, STORYPRISM_DATA_DIR,
# PORT, HOST, ...). Chromium (PDF export, Strava widget) and the fonts the
# Dockerfile installs are wired in; override `chromium = null` to leave them out.
{
  lib,
  stdenv,
  buildNpmPackage,
  nodejs_24,
  python3,
  makeWrapper,
  makeFontsConf,
  chromium,
  liberation_ttf,
  noto-fonts,
  noto-fonts-color-emoji,
}:

buildNpmPackage (finalAttrs: {
  pname = "storyprism";
  version = "0-unstable";

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../server
      ../web
    ];
  };

  npmDepsHash = "sha256-QTxvyCjM6mEbGuRHt4OGzzYVFOfWr628IvLpRa3ABY0=";
  nodejs = nodejs_24;

  nativeBuildInputs = [
    python3 # better-sqlite3 builds from source (its prebuilt download needs the network)
    makeWrapper
  ];
  # The prebuilt sharp (libvips) and onnxruntime-node libraries are left as they
  # are: they are shared libraries loaded into node, which already brings the C++
  # runtime they need, and patchelf'ing libvips-cpp makes it crash on load.

  env = {
    # onnxruntime-node: only the bundled CPU binaries, no CUDA download
    ONNXRUNTIME_NODE_INSTALL = "skip";
    npm_config_build_from_source = "true";
  };

  npmBuildScript = "build";
  npmBuildFlags = [ "--workspace" "web" ];

  installPhase = ''
    runHook preInstall

    npm prune --omit=dev --no-save
    # onnxruntime-node ships every platform plus GPU providers; face detection
    # runs on the CPU of this one
    ort=node_modules/onnxruntime-node/bin/napi-v6
    rm -rf $ort/darwin $ort/win32 $ort/linux/*/libonnxruntime_providers_{cuda,tensorrt}.so
    find $ort/linux -mindepth 1 -maxdepth 1 ! -name ${stdenv.hostPlatform.node.arch} -exec rm -rf {} +

    lib=$out/lib/storyprism
    mkdir -p $lib/web
    cp -r package.json node_modules server $lib/
    cp -r web/dist $lib/web/
    rm -rf $lib/node_modules/{server,web}   # workspace links into the build directory
    # better-sqlite3's build intermediates and test extension
    rm -rf $lib/node_modules/better-sqlite3/{build/Release/obj.target,build/Release/test_extension.node,build/deps,deps,src}
    ln -s ../server $lib/node_modules/server

    makeWrapper ${lib.getExe finalAttrs.nodejs} $out/bin/storyprism \
      --add-flags $lib/server/src/index.js \
      --chdir $lib/server \
      --set-default NODE_ENV production \
      ${lib.optionalString (chromium != null) ''
        --set-default CHROME_EXECUTABLE_PATH ${lib.getExe chromium} \
        --set-default FONTCONFIG_FILE ${makeFontsConf {
          fontDirectories = [ liberation_ttf noto-fonts noto-fonts-color-emoji ];
        }} \
      ''}

    runHook postInstall
  '';

  meta = {
    description = "Turn PhotoPrism albums into editable travel stories, PDFs and photobooks";
    homepage = "https://github.com/coolmast/storyprism";
    license = lib.licenses.agpl3Plus;
    mainProgram = "storyprism";
    platforms = [ "x86_64-linux" "aarch64-linux" ];
  };
})
