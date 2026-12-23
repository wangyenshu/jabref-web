/*
 * poll() that waits, for the threads of the wasm JDK (linked with -Wl,--wrap=poll).
 *
 * Emscripten runs poll() on the browser thread and never blocks there: the timeout is
 * ignored. Java threads waiting in poll() with a timeout (selectors, sockets with timeouts,
 * the AWT toolkit thread) would spin, each sending tens of thousands of calls per second to
 * the browser thread, which then has no time left for the page and drawing.
 *
 * This polls without a timeout and, when nothing is ready, sleeps with back-off (1 ms,
 * doubling up to 16 ms) until a descriptor is ready or the timeout has passed. A selector's
 * wakeup (a write to its pipe) is therefore seen after at most 16 ms.
 */
#include <poll.h>
#include <time.h>
#include <emscripten.h>
#include <emscripten/threading.h>

int __real_poll(struct pollfd *fds, nfds_t nfds, int timeout);

int __wrap_poll(struct pollfd *fds, nfds_t nfds, int timeout) {
    int r = __real_poll(fds, nfds, 0);
    if (r != 0 || timeout == 0 || emscripten_is_main_browser_thread()) {
        return r;
    }
    double deadline = emscripten_get_now() + timeout;   /* unused when timeout < 0 */
    double step = 1.0;
    for (;;) {
        double wait = step;
        if (timeout > 0) {
            double left = deadline - emscripten_get_now();
            if (left <= 0) {
                return 0;
            }
            if (left < wait) {
                wait = left;
            }
        }
        struct timespec ts;
        ts.tv_sec = (time_t)(wait / 1000.0);
        ts.tv_nsec = (long)((wait - ts.tv_sec * 1000.0) * 1000000.0);
        nanosleep(&ts, NULL);
        r = __real_poll(fds, nfds, 0);
        if (r != 0) {
            return r;
        }
        if (step < 16.0) {
            step *= 2.0;
        }
    }
}
