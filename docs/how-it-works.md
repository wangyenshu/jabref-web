# How it works

    index.html, page.js   page UI, file dialog, Files window
    jabref-web.js         loads the runtime and jars, virtual file system, IndexedDB
    jfxwasm.js            canvas, input, requests between page and Java
    openjdk25.wasm        HotSpot Zero, JDK natives, JavaFX natives, Xlib (x11.wasm)
    JabRef jars           started by WebLauncher

## JDK

OpenJDK 25u built with Emscripten. Patch 0001 is the emscripten-forge openjdk21 recipe
rebased onto jdk25u. Patch 0002 adapts it to JDK 25: OS API changes, the static build
without `--enable-static-build`, `os::lookup_function`.

- The VM is Zero, HotSpot's interpreter. There is no JIT.
- The natives are static archives, linked into one `openjdk25.wasm` by
  `jdk/openjdk25-wasm-link`. JNI symbols are found through a generated table. The link
  fails on undefined symbols.
- Java threads are pthreads (Web Workers with shared memory). `main` runs on a worker
  (`PROXY_TO_PTHREAD`).

Changes made for JabRef:

- 0003, 0005: polling `WatchService` (no inotify).
- 0004: NIO without `socketpair` and `epoll`.
- `jdk/kit/poll-wait.c`: `poll()` with a working timeout. Emscripten's `poll()` ignores the
  timeout; without the wrapper, selector threads sent about 25,000 calls per second to the
  browser thread.

## JavaFX

The classes come from the published jars. Monocle is not in them; it is compiled from
jfx27u together with the Wasm platform (`patches/jfx27u`).

- Rendering: Prism's software pipeline draws into a framebuffer in wasm memory. The page
  copies the changed region to a canvas.
- Input: DOM events are queued and read by a Java thread.
- Page requests (`WasmPage`): file dialogs, clipboard, cursor, title, links. The page can
  also call Java, for example to open a file.
- Natives (glass, prism-sw, fonts with FreeType, image loaders) are built with emcc
  (`jfx/build-jfx.sh`).

## AWT

JabRef initialises AWT for the clipboard. AWT uses Xlib from x11.wasm. Its root element is
placed off-screen.

## JabRef

Built with Gradle, with one build-file patch (any JDK 25). `jabref/build-app.sh` adds
Monocle to `javafx-graphics` and removes native libraries from the jars.

`WebLauncher` disables the remote and HTTP servers, the PostgreSQL index and the update
check, then starts JabRef. It tells the page when the window is ready and which libraries
have unsaved changes, and opens files sent by the page.

## File system

    /java            Java runtime (jlink image without the developer tools)
    /app/lib         JabRef jars
    /home/web_user   home directory; libraries in Documents

`/home/web_user`, except caches, is saved to IndexedDB every 15 s and when the page is
hidden.

## Startup

Headless Chromium, 2 cores, served from localhost:

    0–2 s     load and compile
    2–19 s    JVM start, module resolution, WebLauncher
    19–25 s   JabRef main, preferences, JavaFX
    25–37 s   main window, first frame
