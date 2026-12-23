#!/usr/bin/env python3
"""Smoke test for the JabRef site in headless Chromium (Playwright).

    python3 test/jabref/smoke.py http://127.0.0.1:8766/ [--out DIR]

Opens a .bib file through the page, edits a field in the entry editor, saves with Ctrl+S,
downloads the saved file, saves a copy through JabRef's "Save library as" (the page's file
dialog), reloads the page and checks that the files were kept in browser storage.
Exits non-zero on the first failed step; screenshots go to --out.
"""
import argparse, os, sys, time
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = '/home/web_user/Documents'
ap = argparse.ArgumentParser()
ap.add_argument('url')
ap.add_argument('--out', default='/tmp/jabref-smoke')
ap.add_argument('--start-timeout', type=float, default=420)
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
T0 = time.time()
errors = []


def say(*m):
    print('%6.1fs' % (time.time() - T0), *m, flush=True)


def wait(what, cond, timeout, step=1.0):
    end = time.time() + timeout
    while time.time() < end:
        v = cond()
        if v:
            return v
        time.sleep(step)
    fail('timed out after %ds waiting for %s' % (timeout, what))


def fail(msg):
    say('FAIL:', msg)
    try:
        page.screenshot(path=os.path.join(a.out, 'failure.png'), timeout=60000)
        open(os.path.join(a.out, 'jabref.log'), 'w').write(log())
    except Exception as e:
        say('(no screenshot: %s)' % e)
    sys.exit(1)


def shot(name):
    page.screenshot(path=os.path.join(a.out, name + '.png'), timeout=120000)


def log():
    return page.evaluate('(window.jabrefLog || []).join("\\n")')


def vm_read(path):
    return page.evaluate('''p => { try { return new TextDecoder().decode(jabref.M.FS.readFile(p)); }
                                   catch (e) { return null; } }''', path)


def ready_count():
    return log().count('READY')


with sync_playwright() as p:
    browser = p.chromium.launch(args=['--enable-features=SharedArrayBuffer'])
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800}, accept_downloads=True)
    page = ctx.new_page()
    page.on('pageerror', lambda e: (errors.append(str(e)), say('[pageerror]', e)))
    page.on('dialog', lambda d: (say('[dialog]', d.message[:120]), d.accept()))

    # 1. start
    page.goto(a.url)
    wait('JabRef to start', lambda: ready_count() >= 1, a.start_timeout)
    say('JabRef ready')
    time.sleep(3)
    shot('1-start')

    # 2. open a library from "the computer"
    with page.expect_file_chooser(timeout=20000) as fc:
        page.click('#b-open')
    fc.value.set_files(os.path.join(HERE, 'data', 'smoke.bib'))
    wait('the library tab', lambda: 'smoke.bib' in page.title(), 120)
    say('library open:', page.title())
    time.sleep(3)

    # 3. entry editor: double-click the first row, replace the title
    page.mouse.dblclick(700, 204)
    time.sleep(12)
    shot('2-entry-editor')
    page.mouse.click(600, 684)          # Title field
    time.sleep(2)
    page.keyboard.press('Control+A')
    page.keyboard.type('Literate Programming Revisited', delay=60)
    time.sleep(3)
    page.keyboard.press('Tab')
    time.sleep(3)
    shot('3-edited')
    wait('the page to know about the unsaved change',
         lambda: 'smoke.bib' in page.evaluate('jabref.modified'), 20)

    # 4. Ctrl+S writes the file, the page shows a notice with a download button
    page.mouse.click(700, 260)          # back to the table
    time.sleep(2)
    page.keyboard.press('Control+S')
    wait('the saved file', lambda: 'Revisited' in (vm_read(DOCS + '/smoke.bib') or ''), 90)
    say('saved: title changed in smoke.bib')
    wait('the unsaved list to clear', lambda: page.evaluate('jabref.modified.length') == 0, 20)
    wait('the save notice', lambda: page.is_visible('#toast') and 'smoke.bib' in page.inner_text('#toast-text'), 20)
    with page.expect_download(timeout=20000) as dl:
        page.click('#toast-action')
    data = open(dl.value.path(), encoding='utf-8').read()
    if 'Literate Programming Revisited' not in data:
        fail('downloaded file does not contain the edit')
    say('downloaded', dl.value.suggested_filename, len(data), 'bytes')
    shot('4-saved')

    # 5. "Save library as" uses the page's file dialog
    page.mouse.click(700, 260)
    time.sleep(1)
    page.keyboard.press('Control+Shift+S')
    wait('the save dialog', lambda: page.evaluate("document.getElementById('fd').open"), 60)
    shot('5-save-dialog')
    page.fill('#fd-name', 'copy')
    page.press('#fd-name', 'Enter')     # Enter means Save
    wait('copy.bib', lambda: 'Revisited' in (vm_read(DOCS + '/copy.bib') or ''), 90)
    say('saved as copy.bib')
    wait('the library tab to be renamed', lambda: 'copy.bib' in page.title(), 60)

    # 6. the open dialog lists the files
    time.sleep(2)
    page.keyboard.press('Control+O')
    wait('the open dialog', lambda: page.evaluate("document.getElementById('fd').open"), 60)
    names = page.inner_text('#fd-list')
    if 'copy.bib' not in names or 'smoke.bib' not in names:
        fail('open dialog does not list the libraries: %r' % names)
    shot('6-open-dialog')
    page.click('#fd-cancel')
    time.sleep(2)

    # 7. reload: files come back from IndexedDB
    page.evaluate('jabref.persistNow()')
    time.sleep(2)
    page.reload()
    wait('JabRef to start again', lambda: ready_count() >= 1, a.start_timeout)
    for f in ('smoke.bib', 'copy.bib'):
        if 'Revisited' not in (vm_read(DOCS + '/' + f) or ''):
            fail(f + ' was not kept across the reload')
    say('files kept across reload')
    time.sleep(8)
    shot('7-after-reload')
    open(os.path.join(a.out, 'jabref.log'), 'w').write(log())

    browser.close()

if errors:
    say('page errors:', len(errors))
    sys.exit(1)
say('ALL STEPS PASSED')
