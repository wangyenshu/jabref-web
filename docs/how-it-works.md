# How it works

```
page (index.html, page.js)
  └─ jabref-web.js     loads the runtime and the jars, file system, storage
     └─ jfxwasm.js     canvas, input events, requests between page and Java
        └─ openjdk25.wasm
             HotSpot Zero (interpreter) + JDK natives + JavaFX natives + Xlib (x11.wasm)
             └─ JabRef jars, started by WebLauncher
```

## The JVM

OpenJDK 25 is built with Emscripten. The port starts from emscripten-forge's `openjdk21`
recipe: its five patches were rebased onto jdk25u (`patches/jdk25u/0001`). The JDK 25 changes
are in `0002`: the OS API changes, no `--enable-static-build`, and `os::lookup_function`.

- **Interpreter.** The VM is Zero, HotSpot's portable interpreter. There is no JIT, so
  bytecode is interpreted.
- **One module.** All native libraries are static archives. A link step
  (`jdk/openjdk25-wasm-link`) puts libjvm, the JDK natives and the JavaFX natives into one
  `openjdk25.wasm`. A generated symbol table answers JNI lookups (`Java_*`,
  `JNI_OnLoad_<lib>`).
- **Threads.** Java threads are pthreads, which are Web Workers sharing one memory. The
  page must therefore be cross-origin isolated. The program runs on a worker
  (`PROXY_TO_PTHREAD`). The browser thread only draws and handles input.

Fixes found while running JabRef:

| What | Where |
|---|---|
| A `WatchService` without inotify (polling) | `patches/jdk25u` 0003, 0005 |
| NIO without `socketpair` and `epoll` (poll selector) | `patches/jdk25u` 0004 |
| A `poll()` that waits | `jdk/kit/poll-wait.c` |

Emscripten's `poll()` ignores its timeout. Java threads waiting in a selector therefore spun,
sending about 25,000 calls a second to the browser thread. The wrapper sleeps between
checks instead.

## JavaFX

The published JavaFX jars hold the Java classes. Monocle, JavaFX's platform layer for
embedded systems, is not in those jars. It is compiled from jfx27u together with a new
platform, `Wasm` (`patches/jfx27u`).

- **Screen.** The screen is a canvas. Prism's software pipeline renders each window into
  a framebuffer in wasm memory. After each frame, the page copies the changed rectangle
  into the canvas.
- **Input.** DOM pointer, wheel, keyboard and IME events go into a queue. An input thread
  in Java reads the queue and passes the events to Glass.
- **Page requests.** File dialogs, the clipboard, cursors, the window title and opening
  links are requests from Java to the page (`WasmPage`). The page can also send requests
  to Java, for example to open a file.
- **Natives.** Glass, the software renderer, the font code (FreeType) and the image
  loaders are built with emcc as static libraries (`jfx/build-jfx.sh`).

## AWT and x11.wasm

JabRef also starts AWT, which it uses for the clipboard. AWT on Linux talks to an X server.
x11.wasm provides Xlib, backed by the DOM. Its root element is kept off-screen: JavaFX
draws everything that is visible.

## JabRef

JabRef is built from source with gradle. The only change is a build-file patch that accepts
any JDK 25. `jabref/build-app.sh` adds Monocle to JabRef's `javafx-graphics` jar and
removes the native libraries from the jars.

`launcher/.../WebLauncher.java` then does the following:

1. Turns off what needs a desktop: the remote and HTTP servers, the PostgreSQL search
   index and the update check.
2. Starts JabRef's normal `Launcher`.
3. Tells the page when the window is ready and which libraries have unsaved changes.
4. Opens files that the page hands over.

## Files

The Java process sees an in-memory file system:

| Path | Contents |
|---|---|
| `/java` | The Java runtime image (a jlink image without the developer tools) |
| `/app/lib` | JabRef's jars |
| `/home/web_user` | Home directory. Libraries go in `Documents`, and settings are kept by `java.util.prefs` |

Everything under `/home/web_user` except caches is copied to IndexedDB every 15 s and when
the page is hidden. It is restored on the next visit.

## Startup

These timings are from headless Chromium on a 2-core machine, served from localhost:

| Time | Step |
|---|---|
| 0–2 s | Loading the runtime and the jars, decompression, wasm compilation (from the cache) |
| 2–19 s | JVM start, module resolution of about 190 jars, `WebLauncher` |
| 19–25 s | JabRef `main`, then preferences and the JavaFX toolkit |
| 25–37 s | JabRef builds its main window. The first frame is shown and the page sends "ready" |
