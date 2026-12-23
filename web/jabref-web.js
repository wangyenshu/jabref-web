/*
 * jabref-web.js -- runs the JabRef desktop GUI (JavaFX) in the browser on OpenJDK 25 and
 * OpenJFX compiled to WebAssembly, and connects it to the page: a file dialog over the
 * in-browser file system, uploads and downloads, and settings kept between visits.
 *
 * Virtual file system (inside the Java VM):
 *   /app                            JabRef and JavaFX jars (read-only)
 *   /home/web_user/Documents        your libraries; files you open from your computer land here
 *   /home/web_user/.java            JabRef preferences (java.util.prefs)
 *   /home/web_user/.local/share     JabRef data
 * Everything under /home/web_user except caches is kept in IndexedDB.
 */
(function (global) {
  'use strict';

  var HOME = '/home/web_user';
  var DOCS = HOME + '/Documents';
  var PERSIST_ROOT = HOME;
  var PERSIST_SKIP = /\/(\.cache|tmp|\.openjfx)(\/|$)|\.lck$|\.lock$/;
  var PERSIST_MAX_FILE = 64 * 1024 * 1024;
  var DB_NAME = 'jabref-web', STORE = 'files';

  var thisScript = document.currentScript;
  var BASE = (thisScript && thisScript.src.replace(/[^\/]*$/, '')) || './';

  function emitter() {
    var map = {};
    return {
      on: function (n, f) { (map[n] = map[n] || []).push(f); },
      emit: function (n, a, b) {
        (map[n] || []).forEach(function (f) { try { f(a, b); } catch (e) { console.error(e); } });
      }
    };
  }

  function fetchWithProgress(url, total, onProgress) {
    return fetch(url).then(function (resp) {
      if (!resp.ok) throw new Error(url + ': HTTP ' + resp.status);
      if (!resp.body) return resp.arrayBuffer().then(function (b) { return new Uint8Array(b); });
      var reader = resp.body.getReader(), buf = new Uint8Array(total || (1 << 20)), pos = 0;
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return buf.subarray(0, pos);
          if (pos + r.value.length > buf.length) {
            var nb = new Uint8Array(Math.max(buf.length * 2, pos + r.value.length));
            nb.set(buf.subarray(0, pos)); buf = nb;
          }
          buf.set(r.value, pos); pos += r.value.length;
          if (onProgress) onProgress(pos, Math.max(total || 0, pos));
          return pump();
        });
      }
      return pump();
    });
  }

  // the data file of a pack_app.py index, or its pieces (--split) joined
  function fetchParts(dir, idx, onProgress) {
    var total = idx.csize || idx.size;
    if (!idx.parts) return fetchWithProgress(dir + idx.data, total, onProgress);
    var out = new Uint8Array(total), pos = 0;
    return idx.parts.reduce(function (p, name) {
      return p.then(function () {
        var base = pos;
        return fetchWithProgress(dir + name, 0, function (l) { if (onProgress) onProgress(base + l, total); })
          .then(function (u8) { out.set(u8, pos); pos += u8.length; });
      });
    }, Promise.resolve()).then(function () { return out.subarray(0, pos); });
  }

  function gunzipIfNeeded(u8, expectedSize) {
    if (u8.length !== expectedSize && u8[0] === 0x1f && u8[1] === 0x8b) {
      var stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
    }
    return Promise.resolve(u8);
  }

  // ---------------------------------------------------------------- IndexedDB
  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) return reject(new Error('no IndexedDB'));
      var rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore(STORE, { keyPath: 'path' }); };
      rq.onsuccess = function () { resolve(rq.result); };
      rq.onerror = function () { reject(rq.error); };
    });
  }
  function idbAll(db) {
    return new Promise(function (resolve, reject) {
      var rq = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      rq.onsuccess = function () { resolve(rq.result || []); };
      rq.onerror = function () { reject(rq.error); };
    });
  }
  function idbApply(db, puts, dels) {
    return new Promise(function (resolve, reject) {
      if (!puts.length && !dels.length) return resolve();
      var tx = db.transaction(STORE, 'readwrite'), st = tx.objectStore(STORE);
      puts.forEach(function (r) { st.put(r); });
      dels.forEach(function (p) { st.delete(p); });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function saveBlob(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  // ---------------------------------------------------------------- the app
  function JabRefWeb(options) {
    this.opt = options || {};
    this.ev = emitter();
    this.M = null;
    this.fx = null;
    this.db = null;
    this.persisted = {};
    this.persistEnabled = true;
    this.ready = false;
    this.pendingOpen = [];
    this.modified = [];       // libraries with unsaved changes (names)
  }

  JabRefWeb.prototype.on = function (n, f) { this.ev.on(n, f); return this; };

  JabRefWeb.prototype.start = function () {
    var self = this, opt = this.opt;
    if (!global.crossOriginIsolated) {
      return Promise.reject(new Error('This page is not cross-origin isolated, so Java threads cannot run. ' +
        'Serve it over https (or localhost) with COOP/COEP headers, or let coi-serviceworker.js add them (reload once).'));
    }
    var runtime = BASE + 'runtime/';
    var progress = { jre: [0, 0], app: [0, 0] };
    function report(phase) {
      var done = progress.jre[0] + progress.app[0], total = progress.jre[1] + progress.app[1];
      self.ev.emit('progress', { phase: phase, loaded: done, total: total });
    }
    this.fx = new JFXWasm(opt.screen, {
      fileChooser: function (req) { return self.ev.fileChooser ? self.ev.fileChooser(req) : ''; },
      onTitle: function (t) { self.ev.emit('title', t); },
      onFrame: function () { if (!self._firstFrame) { self._firstFrame = true; self.ev.emit('firstframe'); } }
    });
    this.fx.handlers.ready = function () {
      self.ready = true;
      var q = self.pendingOpen; self.pendingOpen = [];
      q.forEach(function (p) { self.fx.callJava('open', p); });
      self.ev.emit('ready');
    };
    this.fx.handlers.modified = function (names) {
      self.modified = names.split('\n').filter(Boolean);
      self.ev.emit('modified', self.modified);
    };

    var appIndexP = fetch(BASE + 'app/jabref-app.json').then(function (r) {
      if (!r.ok) throw new Error('app/jabref-app.json: HTTP ' + r.status);
      return r.json();
    });
    var jreIndexP = fetch(runtime + 'openjdk25-jre.json').then(function (r) {
      if (!r.ok) throw new Error('runtime/openjdk25-jre.json: HTTP ' + r.status);
      return r.json();
    });
    var dbP = openDb().then(function (db) { self.db = db; return idbAll(db); })
      .catch(function (e) { console.warn('jabref-web: no persistent storage:', e); return []; });

    return Promise.all([appIndexP, jreIndexP]).then(function (idx) {
      var appIdx = idx[0], jreIdx = idx[1];
      progress.app[1] = appIdx.csize || appIdx.size;
      progress.jre[1] = jreIdx.csize || jreIdx.size;
      report('download');
      var appDataP = fetchParts(BASE + 'app/', appIdx, function (l, t) {
        progress.app = [l, t]; report('download');
      }).then(function (u8) { return gunzipIfNeeded(u8, appIdx.size); });
      return new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = runtime + 'openjdk25.js';
        s.onload = resolve;
        s.onerror = function () { reject(new Error('cannot load ' + s.src)); };
        document.head.appendChild(s);
      }).then(function () {
        // AWT (JabRef uses its clipboard) gets an off-screen X11 root: all drawing is JavaFX's
        var awtRoot = document.createElement('div');
        awtRoot.style.cssText = 'position:fixed;left:-20000px;top:0;width:1024px;height:768px;' +
          'visibility:hidden;pointer-events:none;';
        document.body.appendChild(awtRoot);
        return global.createOpenJDK25Module({
          thisProgram: '/java/bin/java',
          x11WasmRoot: awtRoot,
          x11WasmDocumentTitle: false,
          x11WasmWindowManager: false,
          locateFile: function (p) { return runtime + p; },
          jreIndex: 'openjdk25-jre.json',
          javaEnv: Object.assign({ LANG: (opt.language || 'en') + '.UTF-8' }, opt.env || {}),
          print: function (s) { self.ev.emit('log', s, 'out'); },
          printErr: function (s) { self.ev.emit('log', s, 'err'); },
          onJreProgress: function (l, t) { progress.jre = [l, t]; report('download'); },
          onExit: function (code) { self.ready = false; self.ev.emit('exit', code); },
          onAbort: function (what) { self.ev.emit('abort', String(what)); },
          preRun: [function (M) {
            M.addRunDependency('jabref-app');
            Promise.all([appDataP, dbP]).then(function (r) {
              var data = r[0], stored = r[1];
              if (data.length !== appIdx.size) throw new Error('app data size mismatch');
              appIdx.files.forEach(function (f) {
                var p = '/app/' + f.p, slash = p.lastIndexOf('/');
                M.FS.mkdirTree(p.substring(0, slash));
                M.FS.writeFile(p, data.subarray(f.o, f.o + f.s));
              });
              M.FS.mkdirTree(DOCS);
              stored.forEach(function (rec) {
                try {
                  var slash = rec.path.lastIndexOf('/');
                  M.FS.mkdirTree(rec.path.substring(0, slash));
                  M.FS.writeFile(rec.path, new Uint8Array(rec.data));
                  if (rec.mtime) M.FS.utime(rec.path, rec.mtime, rec.mtime);
                  self.persisted[rec.path] = { size: rec.data.byteLength, mtime: rec.mtime };
                } catch (e) { console.warn('jabref-web: cannot restore ' + rec.path, e); }
              });
              if (opt.seed) opt.seed(M);
              M.removeRunDependency('jabref-app');
            }).catch(function (e) {
              self.ev.emit('abort', 'Loading JabRef failed: ' + e);
            });
          }]
        });
      });
    }).then(function (M) {
      self.M = M;
      self.fx.attach(M);
      var args = (self.opt.jvmArgs || []).concat(self.opt.args || []);
      self.ev.emit('progress', { phase: 'starting', loaded: 1, total: 1 });
      M.callMain(args);
      self._startPersistence();
      return self;
    });
  };

  // ------------------------------------------------------------ files in the VM
  JabRefWeb.prototype.uniquePath = function (dir, name) {
    var FS = this.M.FS;
    name = name.replace(/[\/\\\u0000]/g, '_') || 'file';
    var p = dir + '/' + name, dot = name.lastIndexOf('.'), i = 1;
    var stem = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : '';
    while (FS.analyzePath(p).exists) p = dir + '/' + stem + ' (' + (i++) + ')' + ext;
    return p;
  };

  /** Copy browser File objects into the VM (replacing files of the same name). */
  JabRefWeb.prototype.importFiles = function (files, dir) {
    var self = this;
    dir = dir || DOCS;
    return Promise.all(Array.prototype.map.call(files, function (f) {
      return f.arrayBuffer().then(function (buf) {
        self.M.FS.mkdirTree(dir);
        var p = dir + '/' + f.name.replace(/[\/\\]/g, '_');
        self.M.FS.writeFile(p, new Uint8Array(buf));
        return p;
      });
    })).then(function (paths) { self.ev.emit('fschange'); self.persistSoon(); return paths; });
  };

  /** Open VM paths in JabRef (queued until the GUI is ready). */
  JabRefWeb.prototype.open = function (paths) {
    paths.forEach(function (p) {
      if (this.ready) this.fx.callJava('open', p); else this.pendingOpen.push(p);
    }, this);
  };

  JabRefWeb.prototype.openLocalFiles = function (files) {
    var self = this;
    return this.importFiles(files, DOCS).then(function (paths) {
      self.open(paths.filter(function (p) { return /\.bib$/i.test(p); }));
      return paths;
    });
  };

  /** List a directory: [{name, path, dir, size, mtime}] */
  JabRefWeb.prototype.list = function (dir) {
    var FS = this.M.FS, out = [], names;
    try { names = FS.readdir(dir); } catch (e) { return out; }
    names.forEach(function (n) {
      if (n === '.' || n === '..') return;
      var p = dir.replace(/\/$/, '') + '/' + n, st;
      try { st = FS.stat(p); } catch (e) { return; }
      out.push({ name: n, path: p, dir: FS.isDir(st.mode), size: st.size, mtime: new Date(st.mtime) });
    });
    out.sort(function (a, b) { return (b.dir - a.dir) || a.name.localeCompare(b.name); });
    return out;
  };

  JabRefWeb.prototype.walk = function (dir, out) {
    out = out || [];
    this.list(dir).forEach(function (e) {
      if (e.dir) this.walk(e.path, out);
      else out.push(e);
    }, this);
    return out;
  };

  JabRefWeb.prototype.exists = function (path) {
    try { return this.M.FS.analyzePath(path).exists; } catch (e) { return false; }
  };

  JabRefWeb.prototype.isDir = function (path) {
    try { return this.M.FS.isDir(this.M.FS.stat(path).mode); } catch (e) { return false; }
  };

  JabRefWeb.prototype.mkdir = function (path) {
    this.M.FS.mkdirTree(path);
    this.ev.emit('fschange');
  };

  JabRefWeb.prototype.download = function (path) {
    saveBlob(new Blob([this.M.FS.readFile(path)]), path.split('/').pop());
  };

  JabRefWeb.prototype.remove = function (path) {
    var FS = this.M.FS;
    (function rm(p) {
      var st = FS.stat(p);
      if (FS.isDir(st.mode)) {
        FS.readdir(p).forEach(function (n) { if (n !== '.' && n !== '..') rm(p + '/' + n); });
        FS.rmdir(p);
      } else FS.unlink(p);
    })(path);
    this.ev.emit('fschange');
    this.persistSoon();
  };

  JabRefWeb.prototype.mtime = function (path) {
    try { return this.M.FS.stat(path).mtime.getTime(); } catch (e) { return 0; }
  };

  // ------------------------------------------------------------ persistence
  JabRefWeb.prototype._startPersistence = function () {
    var self = this;
    this._persistTimer = setInterval(function () { self.persistNow(); }, 15000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') self.persistNow();
    });
    global.addEventListener('pagehide', function () { self.persistNow(); });
  };

  JabRefWeb.prototype.persistSoon = function (delay) {
    var self = this;
    clearTimeout(this._persistSoon);
    this._persistSoon = setTimeout(function () { self.persistNow(); }, delay || 800);
  };

  /** Copies changed files to IndexedDB (one copy at a time; calls during one queue up). */
  JabRefWeb.prototype.persistNow = function () {
    var self = this;
    this._persisting = (this._persisting || Promise.resolve()).then(function () { return self._persist(); });
    return this._persisting;
  };

  JabRefWeb.prototype._persist = function () {
    if (!this.db || !this.M || !this.persistEnabled) return Promise.resolve();
    var self = this, FS = this.M.FS, seen = {}, puts = [], dels = [];
    this.walk(PERSIST_ROOT).forEach(function (f) {
      if (f.size > PERSIST_MAX_FILE || PERSIST_SKIP.test(f.path)) return;
      var mt = f.mtime.getTime();
      seen[f.path] = true;
      var old = self.persisted[f.path];
      if (!old || old.size !== f.size || old.mtime !== mt) {
        try {
          puts.push({ path: f.path, data: FS.readFile(f.path).slice().buffer, mtime: mt });
          self.persisted[f.path] = { size: f.size, mtime: mt };
        } catch (e) { /* vanished meanwhile */ }
      }
    });
    Object.keys(this.persisted).forEach(function (p) {
      if (!seen[p]) { dels.push(p); delete self.persisted[p]; }
    });
    return idbApply(this.db, puts, dels).catch(function (e) { console.warn('jabref-web: persist failed', e); });
  };

  JabRefWeb.prototype.clearStorage = function () {
    var self = this;
    this.persistEnabled = false;
    if (this.db) this.db.close();
    return new Promise(function (resolve) {
      var rq = indexedDB.deleteDatabase(DB_NAME);
      rq.onsuccess = rq.onerror = rq.onblocked = function () { self.persisted = {}; resolve(); };
    });
  };

  JabRefWeb.HOME = HOME;
  JabRefWeb.DOCS = DOCS;
  JabRefWeb.saveBlob = saveBlob;
  global.JabRefWeb = JabRefWeb;
})(typeof globalThis !== 'undefined' ? globalThis : window);
