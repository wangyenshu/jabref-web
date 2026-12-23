# JabRef in the browser

The JabRef desktop application, with its JavaFX interface, running in a web page.
OpenJDK 25 and OpenJFX 27 are compiled to WebAssembly with Emscripten. JabRef's own jars
run unchanged. Everything runs in the browser: there is no server part.

## What works

The whole JabRef window: menus, toolbar, the entry table, the entry editor, search,
groups, preferences and the other dialogs, keyboard shortcuts and the clipboard.

The page around it adds:

- **Open from computer…** (or drag and drop) copies `.bib` files into the browser and opens them.
- JabRef's Open and Save dialogs are replaced by a page dialog. It shows the browser's
  files and can upload more.
- After each save, a notice offers a download of the saved file.
- **Files** lists the stored files. From there you can download, upload or delete them.
- Libraries and settings stay in the browser (IndexedDB) between visits.
- The page warns before closing if a library has unsaved changes.

## Limits

- **No network from Java.** Web search, fetchers, DOI lookup, AI providers and update checks
  do not work, because a page cannot open the sockets Java uses.
- **No native programs.** The PostgreSQL search index, external PDF viewers and "push to
  application" are not available. Web links open in a new browser tab.
- **Slow.** The JVM is the Zero interpreter (no JIT compiler). On a fast desktop, JabRef starts
  in 35–45 s after the download, and actions in the window take a fraction of a second to a
  few seconds.
- **Large download.** The first visit downloads about 165 MB: 45 MB of runtime and 120 MB of
  JabRef. Later visits use the browser cache.
- **Memory.** WebAssembly is 32-bit: the page reserves up to 2 GB, and the Java heap is capped
  at 1.1 GB.
- **Dialogs.** Dialog windows have no title bar and cannot be moved.
- **Text.** Only the DejaVu fonts are included, and text shaping is simple. Latin, Greek and
  Cyrillic text display correctly. Chinese, Japanese, Korean, Arabic and Indic text do not.
- **Browsers.** Tested in Chromium only. The page needs `SharedArrayBuffer` (cross-origin
  isolation), which current Firefox and Safari also have.

## Build

You need Linux x86_64, git, curl, python3 and about 10 GB of disk space. Then run:

    ./build.sh

This builds everything into `out/site`. The stages are `envs sources jdk jfx jabref app site`,
and `./build.sh jfx app site` runs only those. The JDK stage is the long one. The other
stages take a few minutes each. Conda environments come from conda-forge and
emscripten-forge, and are created with micromamba (see `envs/create.sh`).

Pinned versions:

| Component | Version |
|---|---|
| OpenJDK | `jdk-25.0.5.1-ga` (openjdk/jdk25u) |
| OpenJFX | `27.0.1.1-ga` (openjdk/jfx27u) |
| JabRef | `main@984c192` |
| emscripten | 4.0.9 |
| x11.wasm | 0.1.1 |

## Run

    python3 tools/serve.py out/site 8000      # then open http://localhost:8000/

Java threads are Web Workers sharing memory, so the page must be cross-origin isolated.
`serve.py` sends the COOP/COEP headers that this requires. On static hosts that cannot set
headers, such as GitHub Pages, `coi-serviceworker.js` adds them: the page reloads itself
once on the first visit. All site files are smaller than 50 MB, so any static host works.

## Deploy with GitHub Actions

`.github/workflows/build.yml` runs on every push to `main` (or `master`) and can also be
started by hand. Each run does the following:

1. Builds the site with `build.sh`.
2. Runs the smoke test.
3. Force-pushes the site as a single commit to the `gh-pages` branch, creating the branch on
   the first run.

To publish the site, open the repository's **Settings → Pages** and select "Deploy from a
branch: gh-pages". The JDK build is the slow part. It is cached, so later runs are much
shorter. The test screenshots are kept as an artifact of each run.

## Test

    pip install playwright && playwright install chromium
    python3 test/jabref/smoke.py http://localhost:8000/

The test does the following in headless Chromium:

1. Opens a library and edits a field.
2. Saves and downloads the result.
3. Saves a copy through the page dialog.
4. Reloads and checks that the files were kept.

## Layout

| Path | Contents |
|---|---|
| `build.sh` | All build stages |
| `envs/` | Conda environments (`create.sh`) and `activate.sh` for manual builds |
| `patches/jdk25u` | Emscripten port of OpenJDK 25 (based on emscripten-forge's openjdk21 recipe) |
| `patches/jfx27u` | Monocle "Wasm" platform for JavaFX |
| `patches/jabref` | Lets JabRef build with any JDK 25 |
| `jdk/` | JDK build, packaging and link scripts |
| `jfx/` | JavaFX build script and font configuration |
| `jabref/` | Prepares JabRef's jars for the browser |
| `launcher/` | `WebLauncher`: starts JabRef and connects it to the page |
| `web/` | The page (`index.html`, `page.js`, `jabref-web.js`, `jfxwasm.js`) and `build-site.sh` |
| `test/jabref/` | Smoke test |
| `.github/workflows/` | Build, test and deploy to `gh-pages` |

[docs/how-it-works.md](docs/how-it-works.md) explains the parts and how they fit together.

## License

The scripts, the page and the patches are under the GPL version 2 with the Classpath
Exception, like OpenJDK (see `LICENSE`).

The built site also contains:

| Component | License |
|---|---|
| JabRef | MIT |
| OpenJDK, OpenJFX | GPLv2 with the Classpath Exception |
| x11.wasm | MIT/X11 |
| DejaVu fonts | Bitstream Vera license |
| coi-serviceworker | MIT |
| JabRef's dependencies | Their own licenses; see JabRef's `LICENSE` and `jabgui/build/install` |
