/*
 * jabref-web launcher -- starts the unmodified JabRef GUI (org.jabref.Launcher) in the browser
 * and connects it to the web page (com.sun.glass.ui.monocle.WasmPage).
 *
 * Copyright (c) 2026, the jabref-web authors. MIT License (like JabRef).
 */
package org.jabref.web;

import com.sun.glass.ui.monocle.WasmPage;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.prefs.Preferences;

import javafx.application.Platform;
import javafx.stage.Window;

public final class WebLauncher {

    private WebLauncher() {
    }

    public static void main(String[] args) throws Throwable {
        long t0 = System.currentTimeMillis();
        configurePreferences();
        registerPageRequests();
        watchForMainWindow(t0);

        Class<?> launcher = Class.forName("org.jabref.Launcher");
        Method main = launcher.getDeclaredMethod("main", String[].class);
        main.setAccessible(true);
        try {
            main.invoke(null, (Object) args);
        } catch (java.lang.reflect.InvocationTargetException e) {
            throw e.getCause();
        }
    }

    /// Services that need a desktop (local servers, the embedded PostgreSQL search
    /// database, update checks) are turned off before JabRef reads its preferences.
    private static void configurePreferences() throws Exception {
        Preferences p = Preferences.userRoot().node("/org/jabref");
        p.putBoolean("useRemoteServer", false);        // single-instance socket
        p.putBoolean("enableHttpServer", false);       // browser extension server
        p.putBoolean("enableLanguageServer", false);   // LSP server
        p.putBoolean("searchUsePostgres", false);      // embedded PostgreSQL (native)
        p.putBoolean("versionCheck", false);
        p.putBoolean("windowMaximised", true);         // the page is the screen
        p.flush();
        Files.createDirectories(Path.of(System.getProperty("user.home"), "Documents"));
    }

    private static void registerPageRequests() {
        WasmPage.onRequest("open", path -> openLibrary(Path.of(path)));
    }

    /// Opens a library as if it were given on the command line (UiCommand.OpenLibraries).
    private static void openLibrary(Path path) {
        try {
            Object frame = mainFrame();
            if (frame == null) {
                System.err.println("jabref-web: main window not ready, cannot open " + path);
                return;
            }
            Class<?> openLibraries = Class.forName("org.jabref.logic.UiCommand$OpenLibraries");
            Object command = openLibraries.getConstructor(List.class).newInstance(List.of(path));
            Method handle = frame.getClass().getMethod("handleUiCommands", List.class);
            handle.invoke(frame, List.of(command));
        } catch (ReflectiveOperationException e) {
            e.printStackTrace();
        }
    }

    /// Names of the open libraries with unsaved changes, one per line (FX thread).
    private static String modifiedLibraries() {
        StringBuilder names = new StringBuilder();
        try {
            Object frame = mainFrame();
            for (Object tab : (List<?>) frame.getClass().getMethod("getLibraryTabs").invoke(frame)) {
                if (!(Boolean) tab.getClass().getMethod("isModified").invoke(tab)) {
                    continue;
                }
                Object context = tab.getClass().getMethod("getBibDatabaseContext").invoke(tab);
                Object path = context.getClass().getMethod("getDatabasePath").invoke(context);
                names.append(((java.util.Optional<?>) path).map(p -> ((Path) p).getFileName().toString())
                                                           .orElse("untitled")).append('\n');
            }
        } catch (ReflectiveOperationException | RuntimeException e) {
            return "";
        }
        return names.toString();
    }

    private static Object mainFrame() throws ReflectiveOperationException {
        Class<?> gui = Class.forName("org.jabref.gui.JabRefGUI");
        Field f = gui.getDeclaredField("mainFrame");
        f.setAccessible(true);
        return f.get(null);
    }

    /// Tells the page when JabRef's main window is up (it then sends queued "open" requests),
    /// and afterwards which libraries have unsaved changes (it warns before the page is left).
    private static void watchForMainWindow(long t0) {
        java.util.concurrent.atomic.AtomicBoolean posted = new java.util.concurrent.atomic.AtomicBoolean();
        Thread t = new Thread(() -> {
            try {
                while (!posted.get()) {
                    Thread.sleep(500);
                    Object frame;
                    try {
                        frame = mainFrame();
                    } catch (ReflectiveOperationException | LinkageError e) {
                        continue;   // JabRefGUI not loaded yet
                    }
                    if (frame == null) {
                        continue;
                    }
                    Platform.runLater(() -> {
                        boolean showing = Window.getWindows().stream().anyMatch(Window::isShowing);
                        if (showing && posted.compareAndSet(false, true)) {
                            System.out.println("jabref-web: main window ready after "
                                    + (System.currentTimeMillis() - t0) + " ms");
                            WasmPage.post("ready", "");
                        }
                    });
                }
                String[] last = {""};
                while (true) {
                    Thread.sleep(1500);
                    Platform.runLater(() -> {
                        String now = modifiedLibraries();
                        if (!now.equals(last[0])) {
                            last[0] = now;
                            WasmPage.post("modified", now);
                        }
                    });
                }
            } catch (InterruptedException ignored) {
            }
        }, "jabref-web ready");
        t.setDaemon(true);
        t.start();
    }
}
