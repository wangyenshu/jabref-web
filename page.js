/*
 * page.js -- the page around JabRef: loading screen, toolbar, the file dialog that JabRef's
 * open/save dialogs use, the Files window, and a notice with a download button after each save.
 */
(function () {
  'use strict';

  var DOCS = JabRefWeb.DOCS;
  var $ = function (id) { return document.getElementById(id); };
  // ?jvm=... and ?args=... add Java options and JabRef arguments, for debugging on this
  // machine only: on a hosted copy a link could otherwise pass arguments to JabRef
  var params = new URLSearchParams(location.search);
  var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var extra = function (name) { return local ? (params.get(name) || '').split(',').filter(Boolean) : []; };

  var JVM_ARGS = [
    '-Xmx1100m', '-Dos.name=Linux',
    '-Dglass.platform=Monocle', '-Dmonocle.platform=Wasm', '-Dprism.order=sw',
    '-Dprism.fontdir=/java/lib/fonts', '-Dprism.useFontConfig=false',
    '--enable-native-access=javafx.graphics,ALL-UNNAMED',
    '--add-opens', 'java.base/java.nio=org.apache.pdfbox.io',
    '--add-opens', 'java.base/jdk.internal.ref=org.apache.pdfbox.io',
    '--add-opens', 'org.jabref/org.jabref=ALL-UNNAMED',
    '--add-opens', 'org.jabref/org.jabref.gui=ALL-UNNAMED',
    '--add-exports', 'javafx.graphics/com.sun.glass.ui.monocle=ALL-UNNAMED',
    '--module-path', '/app/lib', '--add-modules', 'org.jabref'
  ];

  // log lines are kept for debugging (window.jabrefLog) and shown in the console
  var t0 = performance.now(), logLines = window.jabrefLog = [];
  function log(s) {
    var line = ((performance.now() - t0) / 1000).toFixed(1) + 's ' + s;
    logLines.push(line);
    if (logLines.length > 20000) logLines.splice(0, 5000);
    console.log(line);
  }

  var app = window.jabref = new JabRefWeb({
    screen: $('screen'),
    language: params.get('lang') || 'en',
    jvmArgs: JVM_ARGS.concat(extra('jvm')),
    args: ['-cp', '/app/jabref-web.jar', 'org.jabref.web.WebLauncher'].concat(extra('args'))
  });

  // ------------------------------------------------------------ status and loading
  function setStatus(s) { $('status').textContent = s || ''; }
  function mb(n) { return Math.round(n / 1048576); }
  function fail(msg) {
    $('loading').hidden = false;
    $('loading').className = 'error';
    $('load-text').textContent = msg;
    setStatus('');
  }

  app.on('progress', function (p) {
    if (p.phase === 'download') {
      $('load-text').textContent = 'Downloading ' + mb(p.loaded) + ' / ' + mb(p.total) + ' MB';
      $('load-bar').style.width = (p.total ? 100 * p.loaded / p.total : 0) + '%';
    } else {
      $('load-text').textContent = 'Starting Java…';
      $('load-bar').style.width = '100%';
    }
  });
  app.on('log', function (s) { log(s); });
  app.on('firstframe', function () {
    log('first frame');
    $('loading').hidden = true;
    if (!app.ready) setStatus('Starting JabRef…');
  });
  app.on('ready', function () {
    log('READY');
    setStatus('');
    $('b-open').disabled = $('b-files').disabled = false;
    scanDocs(false);
    setInterval(function () { scanDocs(true); }, 2000);
  });
  app.on('title', function (t) { document.title = t || 'JabRef'; });
  app.on('abort', function (w) { log('ABORT ' + w); fail('JabRef stopped with an error:\n' + w); });
  app.on('exit', function (c) {
    log('exit ' + c);
    app.persistNow();
    fail('JabRef has quit. Reload the page to start it again.');
  });
  app.on('fschange', function () { scanDocs(false); });

  // JabRef reports libraries with unsaved changes; leaving the page would lose them
  var unsaved = [];
  app.on('modified', function (names) { unsaved = names; });
  window.addEventListener('beforeunload', function (e) {
    if (unsaved.length) { e.preventDefault(); e.returnValue = ''; }
  });

  fetch('build-info.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (b) {
    if (b) $('about-version').textContent = 'JabRef ' + b.jabref + ', OpenJDK ' + b.jdk + ', JavaFX ' + b.javafx + '. Built ' + b.date + '.';
  }).catch(function () {});

  app.start().then(function () { log('java started'); }).catch(function (e) { log('ERROR ' + e); fail(String(e.message || e)); });

  // ------------------------------------------------------------ helpers
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function size(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function date(d) {
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) + ' ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function parent(p) { var i = p.lastIndexOf('/'); return i > 0 ? p.substring(0, i) : '/'; }
  function join(dir, name) { return name.charAt(0) === '/' ? name : dir.replace(/\/$/, '') + '/' + name; }
  function pickFiles(accept) {
    return new Promise(function (resolve) {
      var inp = $('pick');
      inp.accept = accept || '';
      inp.value = '';
      inp.onchange = function () { resolve(Array.prototype.slice.call(inp.files)); };
      inp.oncancel = function () { resolve([]); };
      inp.click();
    });
  }
  // copies files into DIR, asking before it replaces files that are already there
  function upload(files, dir) {
    var existing = files.filter(function (f) { return app.exists(dir + '/' + f.name.replace(/[\/\\]/g, '_')); });
    if (existing.length && !confirm('Replace ' + existing.map(function (f) { return f.name; }).join(', ') +
        ' in ' + dir + '?')) {
      return Promise.resolve([]);
    }
    return app.importFiles(files, dir);
  }
  // copies files into Documents and opens the libraries among them in JabRef
  function openFromComputer(files) {
    if (!files.length) return;
    upload(files, DOCS).then(function (paths) {
      app.open(paths.filter(function (p) { return /\.(bib|bibtex|biblatex)$/i.test(p); }));
    });
  }
  function refocus() { setTimeout(function () { if (app.fx && app.fx.input) app.fx.input.focus({ preventScroll: true }); }, 0); }

  // ------------------------------------------------------------ toolbar
  $('b-open').onclick = function () {
    pickFiles('.bib,.bibtex,.biblatex').then(function (files) {
      openFromComputer(files);
      refocus();
    });
  };
  $('b-files').onclick = showFiles;
  $('b-about').onclick = function () { $('about').showModal(); };
  $('about').addEventListener('close', refocus);

  // drag and drop .bib files onto the page
  var dragDepth = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0; }
  window.addEventListener('dragenter', function (e) {
    if (!hasFiles(e) || !app.ready) return;
    dragDepth++; document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', function () {
    if (dragDepth && --dragDepth === 0) document.body.classList.remove('dragging');
  });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0; document.body.classList.remove('dragging');
    if (app.ready) openFromComputer(Array.prototype.slice.call(e.dataTransfer.files));
  });

  // ------------------------------------------------------------ JabRef's file dialogs
  function matches(name, filter) {
    if (!filter) return true;
    var lower = name.toLowerCase();
    return filter.extensions.some(function (x) {
      if (x === '*' || x === '*.*') return true;
      return x.indexOf('*.') === 0 && lower.slice(-(x.length - 1)) === x.substring(1).toLowerCase();
    });
  }
  function startDir(folder) {
    if (folder && app.isDir(folder)) return folder;
    if (folder && app.isDir(parent(folder))) return parent(folder);
    return DOCS;
  }

  app.ev.fileChooser = function (req) {
    log('file dialog: ' + req.type + ' ' + (req.folder || ''));
    return new Promise(function (resolve) {
      var dlg = $('fd'), list = $('fd-list'), nameIn = $('fd-name'), filterSel = $('fd-filter');
      var type = req.type, folderMode = type === 'folder', save = type === 'save';
      var filters = (req.filters || []).filter(function (f) { return f.extensions && f.extensions.length; });
      var fi = req.defaultFilter >= 0 && req.defaultFilter < filters.length ? req.defaultFilter : 0;
      var dir = startDir(req.folder), selected = [], answer = '';

      $('fd-title').textContent = req.title || (folderMode ? 'Select folder' : save ? 'Save' : 'Open');
      $('fd-ok').textContent = folderMode ? 'Select' : save ? 'Save' : 'Open';
      $('fd-name-row').hidden = !save;
      $('fd-filter-row').hidden = folderMode || filters.length === 0;
      nameIn.value = req.filename || '';
      filterSel.innerHTML = '';
      filters.forEach(function (f, i) {
        var o = el('option', null, f.description + ' (' + f.extensions.join(', ') + ')');
        o.value = i;
        filterSel.appendChild(o);
      });
      filterSel.value = fi;
      filterSel.onchange = function () { fi = +filterSel.value; render(); };

      function go(d) { dir = d; selected = []; render(); }
      function render() {
        var path = $('fd-path');
        path.innerHTML = '';
        var parts = dir.split('/').filter(Boolean), acc = '';
        var root = el('button', null, '/'); root.type = 'button'; root.onclick = function () { go('/'); };
        path.appendChild(root);
        parts.forEach(function (p, i) {
          acc += '/' + p;
          var target = acc;
          if (i > 0) path.appendChild(el('span', null, '/'));
          var b = el('button', null, p); b.type = 'button';
          b.onclick = function () { go(target); };
          path.appendChild(b);
        });
        list.innerHTML = '';
        var entries = app.list(dir).filter(function (e) {
          if (e.name.charAt(0) === '.') return false;
          if (e.dir) return true;
          return !folderMode && matches(e.name, filters[fi]);
        });
        if (dir !== '/') entries.unshift({ name: '..', path: parent(dir), dir: true, up: true });
        entries.forEach(function (e) {
          var row = el('div', 'item' + (selected.indexOf(e.path) >= 0 ? ' sel' : ''));
          row.appendChild(el('span', 'n' + (e.dir ? ' dir' : ''), e.name));
          row.appendChild(el('span', 's', e.dir ? '' : size(e.size)));
          row.appendChild(el('span', 'd', e.mtime ? date(e.mtime) : ''));
          row.onclick = function (ev) {
            if (e.up) return;
            if (e.dir && !folderMode) { selected = []; }
            else if (req.multiple && (ev.ctrlKey || ev.metaKey)) {
              var k = selected.indexOf(e.path);
              if (k >= 0) selected.splice(k, 1); else selected.push(e.path);
            } else selected = [e.path];
            if (save && !e.dir) nameIn.value = e.name;
            render();
          };
          row.ondblclick = function () {
            if (e.dir) go(e.path);
            else { selected = [e.path]; accept(); }
          };
          list.appendChild(row);
        });
        if (!entries.length || (entries.length === 1 && entries[0].up)) {
          list.appendChild(el('div', 'empty', folderMode ? 'No folders here.' :
            'No matching files here. Use Upload… to add files from your computer.'));
        }
      }

      function accept() {
        if (folderMode) {
          answer = '-1\n' + (selected[0] || dir);
        } else if (save) {
          var name = nameIn.value.trim();
          if (!name) { nameIn.focus(); return false; }
          var p = join(dir, name);
          if (app.isDir(p)) { go(p); nameIn.value = ''; return false; }
          var f = filters[fi];
          if (name.indexOf('.') < 0 && f && f.extensions.length === 1 && /^\*\.\w+$/.test(f.extensions[0])) {
            p += f.extensions[0].substring(1);
          }
          if (!app.isDir(parent(p))) { alert('The folder ' + parent(p) + ' does not exist.'); return false; }
          if (app.exists(p) && !confirm(p.split('/').pop() + ' already exists. Replace it?')) return false;
          answer = (filters.length ? fi : -1) + '\n' + p;
        } else {
          var files = selected.filter(function (p) { return !app.isDir(p); });
          if (!files.length) return false;
          answer = (filters.length ? fi : -1) + '\n' + files.join('\n');
        }
        dlg.close('ok');
        return true;
      }

      // Enter in the name field submits the form with the OK button (Cancel is not a submit button)
      dlg.querySelector('form').onsubmit = function (ev) {
        ev.preventDefault();
        accept();
      };
      $('fd-cancel').onclick = function () { dlg.close('cancel'); };
      list.onkeydown = function (ev) {
        if (ev.key === 'Backspace' && dir !== '/') { go(parent(dir)); ev.preventDefault(); }
      };
      $('fd-upload').onclick = function () {
        pickFiles('').then(function (files) {
          if (!files.length) return;
          upload(files, dir).then(function (paths) {
            if (!paths.length) return;
            selected = req.multiple ? paths : paths.slice(0, 1);
            if (save && paths.length) nameIn.value = paths[0].split('/').pop();
            render();
          });
        });
      };
      $('fd-mkdir').onclick = function () {
        var n = prompt('Name of the new folder:');
        if (!n) return;
        var p = join(dir, n.trim());
        try { app.mkdir(p); go(p); } catch (e) { alert('Cannot create ' + p + ': ' + e); }
      };
      dlg.onclose = function () {
        dlg.onclose = null;
        refocus();
        resolve(dlg.returnValue === 'ok' ? answer : '');
      };
      dlg.returnValue = '';
      render();
      dlg.showModal();
      (save ? nameIn : list).focus();
      if (save) nameIn.select();
    });
  };

  // ------------------------------------------------------------ Files window
  function showFiles() {
    var list = $('files-list');
    function render() {
      list.innerHTML = '';
      var files = app.walk(DOCS).filter(function (f) { return !/\/\./.test(f.path.substring(DOCS.length)); });
      if (!files.length) list.appendChild(el('div', 'empty', 'No files yet.'));
      files.forEach(function (f) {
        var row = el('div', 'item');
        row.appendChild(el('span', 'n', f.path.substring(DOCS.length + 1)));
        row.appendChild(el('span', 's', size(f.size)));
        row.appendChild(el('span', 'd', date(f.mtime)));
        var dl = el('button', null, 'Download'); dl.type = 'button';
        dl.onclick = function () { app.download(f.path); };
        var rm = el('button', null, 'Delete'); rm.type = 'button';
        rm.onclick = function () {
          if (confirm('Delete ' + f.path.substring(DOCS.length + 1) + ' from this browser?')) { app.remove(f.path); render(); }
        };
        row.appendChild(dl); row.appendChild(rm);
        list.appendChild(row);
      });
    }
    $('files-upload').onclick = function () {
      pickFiles('').then(function (files) { if (files.length) upload(files, DOCS).then(render); });
    };
    $('files-reset').onclick = function () {
      if (!confirm('Delete all libraries and settings stored in this browser and restart JabRef?')) return;
      app.clearStorage().then(function () { location.reload(); });
    };
    $('files').onclose = refocus;
    render();
    $('files').showModal();
  }

  // ------------------------------------------------------------ notice after saving
  var known = {};
  function skipped(p) { return /\/\.|\.(tmp|sav|bak)$|~$/.test(p.substring(DOCS.length)); }
  function scanDocs(notify) {
    if (!app.M) return;
    var changed = [];
    app.walk(DOCS).forEach(function (f) {
      if (skipped(f.path)) return;
      var m = f.mtime.getTime();
      if (notify && known[f.path] !== m) changed.push(f.path);
      known[f.path] = m;
    });
    if (changed.length) {
      app.persistSoon();
      toast('Saved ' + changed.map(function (p) { return p.split('/').pop(); }).join(', '),
        'Download', function () { changed.forEach(function (p) { app.download(p); }); });
    }
  }

  var toastTimer;
  function toast(text, action, fn) {
    $('toast-text').textContent = text;
    $('toast-action').textContent = action || '';
    $('toast-action').hidden = !action;
    $('toast-action').onclick = function () { fn(); hide(); };
    $('toast-close').onclick = hide;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, 10000);
    function hide() { $('toast').hidden = true; refocus(); }
  }
})();
