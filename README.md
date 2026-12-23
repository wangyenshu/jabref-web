# jabref-web

JabRef's desktop GUI (JavaFX) in the browser. OpenJDK 25 and OpenJFX 27 are compiled to
WebAssembly with Emscripten. JabRef's jars are used as its Gradle build produces them.

## Status

Works: main window, entry table, entry editor, search, groups, preferences and other dialogs,
keyboard input, clipboard.

Added by the page:

- "Open from computer…" and drag and drop copy `.bib` files into the browser and open them.
- JabRef's open and save dialogs are replaced by an HTML dialog over the browser's files.
- After a save, the saved file is offered as a download. "Files" lists the stored files.
- Files and settings in the home directory are stored in IndexedDB.
- Leaving the page with unsaved changes asks for confirmation.

Not supported or known issues:

- Network access from Java: web search, fetchers, DOI lookup, AI, update check.
- Native programs: PostgreSQL search index, PDF viewers, push to applications. Only `http(s)`
  and `mailto` links are opened.
- Speed: the VM is the Zero interpreter. Startup takes 35–45 s after the download.
- Download: about 165 MB (runtime 45 MB, JabRef 120 MB), cached by the browser.
- Memory: 2 GB maximum (wasm32), Java heap 1.1 GB.
- Dialog windows have no title bar and cannot be moved.
- Fonts: DejaVu only, no complex text shaping. CJK, Arabic and Indic text do not display
  correctly.
- Tested in Chromium only. Requires `SharedArrayBuffer` (cross-origin isolation).

## Build

Requirements: Linux x86_64, git, curl, python3, about 10 GB of disk space.

    bash build.sh                 # all stages
    bash build.sh jfx app site    # selected stages

Stages: `envs sources jdk jfx jabref app site`. Output: `out/site`. The `jdk` stage takes
the longest.

Versions: OpenJDK `jdk-25.0.5.1-ga`, OpenJFX `27.0.1.1-ga`, JabRef `984c192`,
Emscripten 4.0.9, x11.wasm 0.1.1. Toolchain and libraries come from conda-forge and
emscripten-forge (`envs/create.sh`).

## Run

    python3 tools/serve.py out/site 8000

The page must be cross-origin isolated. `serve.py` sets the COOP/COEP headers. On hosts
that cannot set headers, `coi-serviceworker.js` adds them (one reload on the first visit).
No file is larger than 50 MB.

## Test

    pip install playwright && playwright install chromium
    python3 test/jabref/smoke.py http://localhost:8000/

The test opens a library, edits a field, saves, downloads the file, saves a copy through the
page dialog, reloads, and checks that the files were kept.

## CI

`.github/workflows/build.yml` builds the site, runs the test and force-pushes `out/site` to
the `gh-pages` branch as one commit. Set the Pages source to the `gh-pages` branch. The
environments, the JDK build and the Gradle cache are cached between runs.

## Layout

    build.sh           build stages
    envs/              conda environments (create.sh), activate.sh
    patches/jdk25u/    OpenJDK Emscripten port, based on emscripten-forge's openjdk21 recipe
    patches/jfx27u/    Monocle "Wasm" platform
    patches/jabref/    build with any JDK 25
    jdk/               JDK build, packaging and link
    jfx/               JavaFX natives and Monocle
    jabref/            prepares JabRef's jars
    launcher/          WebLauncher
    web/               page and build-site.sh
    test/jabref/       smoke test

Details: [docs/how-it-works.md](docs/how-it-works.md).

## License

GPL-2.0 with the Classpath Exception (`LICENSE`). The built site also contains JabRef (MIT),
OpenJDK and OpenJFX (GPL-2.0 with the Classpath Exception), x11.wasm (MIT/X11), the DejaVu
fonts, coi-serviceworker (MIT), and JabRef's dependencies under their own licenses.
