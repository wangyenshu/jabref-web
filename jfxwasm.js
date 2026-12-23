/*
 * jfxwasm.js -- the page side of JavaFX's Monocle "Wasm" platform (libglass_wasm).
 *
 *   var fx = new JFXWasm(container, { fileChooser: function (request) { ... } });
 *   moduleArg.jfxwasm = fx;            // before the runtime module is created
 *   fx.attach(Module);                 // once the module exists
 *
 * JavaFX draws into one canvas that fills `container`: frames are composed in wasm memory
 * and copied here on animation frames. Mouse, wheel and keyboard input on the canvas, its
 * size, and text pasted into the page go to Java as events. Java asks the page for things
 * through `handlers` (cursor, title, showDocument, clipboardWrite, fileChooser, and any
 * the application adds); the page can ask Java with callJava(method, argument).
 */
(function (global) {
  'use strict';

  var EV = { MOVE: 1, DOWN: 2, UP: 3, WHEEL: 4, KEY_DOWN: 5, KEY_UP: 6, RESIZE: 7, TYPED: 8, FOCUS: 9, LEAVE: 10 };
  var MOD = { SHIFT: 1, CTRL: 2, ALT: 4, META: 8 };
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  // KeyboardEvent.code -> Glass virtual key code (com.sun.glass.events.KeyEvent)
  var KEYS = {
    Enter: 0x0A, NumpadEnter: 0x0A, Backspace: 0x08, Tab: 0x09, Escape: 0x1B, Space: 0x20,
    PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
    ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
    Insert: 0x9B, Delete: 0x7F, Pause: 0x13, PrintScreen: 0x9A, ContextMenu: 0x020D,
    ShiftLeft: 0x10, ShiftRight: 0x10, ControlLeft: 0x11, ControlRight: 0x11,
    AltLeft: 0x12, AltRight: 0x12, MetaLeft: 0x020C, MetaRight: 0x020C, OSLeft: 0x020C, OSRight: 0x020C,
    CapsLock: 0x14, NumLock: 0x90, ScrollLock: 0x91,
    Minus: 0x2D, Equal: 0x3D, BracketLeft: 0x5B, BracketRight: 0x5D, Backslash: 0x5C,
    IntlBackslash: 0x5C, Semicolon: 0x3B, Quote: 0xDE, Backquote: 0xC0, Comma: 0x2C,
    Period: 0x2E, Slash: 0x2F,
    NumpadMultiply: 0x6A, NumpadAdd: 0x6B, NumpadSubtract: 0x6D, NumpadDecimal: 0x6E,
    NumpadDivide: 0x6F, NumpadComma: 0x6C
  };
  (function () {
    var i;
    for (i = 0; i < 26; i++) KEYS['Key' + String.fromCharCode(65 + i)] = 0x41 + i;
    for (i = 0; i < 10; i++) { KEYS['Digit' + i] = 0x30 + i; KEYS['Numpad' + i] = 0x60 + i; }
    for (i = 1; i <= 12; i++) KEYS['F' + i] = 0x70 + i - 1;
  })();

  function JFXWasm(container, options) {
    this.container = container;
    this.opt = options || {};
    this.M = null;
    this.handlers = {};
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'jfxwasm-canvas';
    this.canvas.style.cssText = 'display:block;width:100%;height:100%;outline:none;touch-action:none;';
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.image = null;
    this.framePending = false;
    this.frameOut = 0;
    // focus target for keyboard input, IME composition and paste
    this.input = document.createElement('textarea');
    this.input.setAttribute('autocomplete', 'off');
    this.input.setAttribute('autocorrect', 'off');
    this.input.setAttribute('autocapitalize', 'off');
    this.input.setAttribute('spellcheck', 'false');
    this.input.setAttribute('aria-label', 'Keyboard input');
    this.input.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;' +
      'border:0;padding:0;margin:0;resize:none;overflow:hidden;z-index:-1;';
    container.appendChild(this.canvas);
    container.appendChild(this.input);
    this.size = this.measure();
    this._installHandlers();
  }

  JFXWasm.prototype.measure = function () {
    var r = this.container.getBoundingClientRect();
    return { w: Math.max(100, Math.floor(r.width)), h: Math.max(100, Math.floor(r.height)) };
  };

  /** Called once the Emscripten module exists (onRuntimeInitialized). */
  JFXWasm.prototype.attach = function (M) {
    var self = this;
    this.M = M;
    M.jfxwasm = this;
    this.frameOut = M._malloc(32);
    M._jfxwasm_set_screen_size(this.size.w, this.size.h);
    this.canvas.width = this.size.w;
    this.canvas.height = this.size.h;
    this._installInput();
    if (global.ResizeObserver) {
      new ResizeObserver(function () { self._resized(); }).observe(this.container);
    } else {
      global.addEventListener('resize', function () { self._resized(); });
    }
  };

  JFXWasm.prototype.push = function (type, a, b, c, d, e) {
    if (this.M) this.M._jfxwasm_push_event(type, a | 0, b | 0, c | 0, d | 0, e | 0);
  };

  /** Ask Java to run the handler registered with WasmPage.onRequest(method, ...). */
  JFXWasm.prototype.callJava = function (method, argument) {
    var M = this.M;
    if (!M) return;
    var s = method + '\n' + (argument == null ? '' : String(argument));
    var n = M.lengthBytesUTF8(s) + 1, p = M._malloc(n);
    M.stringToUTF8(s, p, n);
    M._jfxwasm_call_java(p);
    M._free(p);
  };

  // ------------------------------------------------------------------ frames
  JFXWasm.prototype._heap = function () {
    this.M.UTF8ToString(this.frameOut, 0);   // refreshes M.HEAPU8 after memory growth
    return this.M.HEAPU8;
  };

  JFXWasm.prototype.requestFrame = function () {
    var self = this;
    if (this.framePending) return;
    this.framePending = true;
    global.requestAnimationFrame(function () { self.framePending = false; self._draw(); });
  };

  JFXWasm.prototype._draw = function () {
    var M = this.M, out = this.frameOut;
    var got = M._jfxwasm_take_frame(out);
    if (got < 0) {             // Java is writing the framebuffer: next animation frame
      this.requestFrame();
      return;
    }
    if (got === 0) return;
    try {
      var heap = this._heap();
      var v = new Int32Array(heap.buffer, out, 7);
      var ptr = v[0], w = v[1], h = v[2], x0 = v[3], y0 = v[4], x1 = v[5], y1 = v[6];
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.image = null;
        x0 = 0; y0 = 0; x1 = w; y1 = h;
      }
      if (!this.image || this.image.width !== w || this.image.height !== h) {
        this.image = this.ctx.createImageData(w, h);
        x0 = 0; y0 = 0; x1 = w; y1 = h;
      }
      var data = this.image.data, row = w * 4;
      if (x0 === 0 && x1 === w) {
        data.set(heap.subarray(ptr + y0 * row, ptr + y1 * row), y0 * row);
      } else {
        for (var y = y0; y < y1; y++) {
          data.set(heap.subarray(ptr + y * row + x0 * 4, ptr + y * row + x1 * 4), y * row + x0 * 4);
        }
      }
      this.ctx.putImageData(this.image, 0, 0, x0, y0, x1 - x0, y1 - y0);
    } finally {
      M._jfxwasm_release_frame();
    }
    if (this.opt.onFrame) this.opt.onFrame();
  };

  JFXWasm.prototype._resized = function () {
    var s = this.measure();
    if (s.w === this.size.w && s.h === this.size.h) return;
    this.size = s;
    this.M._jfxwasm_set_screen_size(s.w, s.h);
    this.push(EV.RESIZE, s.w, s.h);
  };

  // ------------------------------------------------------------------ input
  function modifiers(e) {
    var m = 0;
    if (e.shiftKey) m |= MOD.SHIFT;
    var altGraph = e.getModifierState && e.getModifierState('AltGraph');
    if (!altGraph) {
      if (e.ctrlKey) m |= MOD.CTRL;
      if (e.altKey) m |= MOD.ALT;
    }
    if (e.metaKey) m |= IS_MAC ? MOD.CTRL : MOD.META;   // Command acts as Control (Linux shortcuts)
    return m;
  }

  JFXWasm.prototype._pos = function (e) {
    var r = this.canvas.getBoundingClientRect();
    var sx = this.canvas.width / Math.max(1, r.width), sy = this.canvas.height / Math.max(1, r.height);
    return { x: Math.round((e.clientX - r.left) * sx), y: Math.round((e.clientY - r.top) * sy) };
  };

  JFXWasm.prototype._installInput = function () {
    var self = this, c = this.canvas, inp = this.input;
    var focus = function () { if (document.activeElement !== inp) inp.focus({ preventScroll: true }); };

    c.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    c.addEventListener('pointerdown', function (e) {
      var p = self._pos(e);
      c.setPointerCapture(e.pointerId);
      self.push(EV.MOVE, p.x, p.y, 0, modifiers(e));
      self.push(EV.DOWN, p.x, p.y, e.button, modifiers(e));
      // keep keyboard focus in the hidden text field after the browser moves it
      setTimeout(focus, 0);
      e.preventDefault();
    });
    c.addEventListener('pointerup', function (e) {
      var p = self._pos(e);
      self.push(EV.UP, p.x, p.y, e.button, modifiers(e));
      e.preventDefault();
    });
    c.addEventListener('pointermove', function (e) {
      var p = self._pos(e);
      self.push(EV.MOVE, p.x, p.y, 0, modifiers(e));
    });
    c.addEventListener('pointerleave', function () { self.push(EV.LEAVE, 0, 0); });
    c.addEventListener('wheel', function (e) {
      var p = self._pos(e), k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
      self.push(EV.WHEEL, p.x, p.y, Math.round(e.deltaY * k), modifiers(e), Math.round(e.deltaX * k));
      e.preventDefault();
    }, { passive: false });

    // keyboard: keys with a printable character are typed with that character, so any
    // layout works; IME compositions and dead keys arrive as text
    var pendingPaste = null, pasteKeySentAt = 0;
    inp.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;          // IME at work
      var vk = KEYS[e.code] || 0;
      var m = modifiers(e);
      var ch = 0;
      if (e.key && e.key.length > 0 && (m & (MOD.CTRL | MOD.META)) === 0 && e.key !== 'Dead') {
        var cp = e.key.codePointAt(0);
        if (e.key.length === String.fromCodePoint(cp).length && cp >= 0x20 && cp !== 0x7f) ch = cp;
      }
      if (vk === 0x0A) ch = 13;                                  // Enter types "\r" on Linux
      if (vk === 0x09) ch = 9;
      if (vk === 0x08) ch = 8;
      if (vk === 0x1B) ch = 27;
      if (e.key === 'Dead') { return; }                          // completed by an input event
      var isPaste = vk === 0x56 && (m & MOD.CTRL) && !(m & MOD.ALT);
      if (isPaste) {
        // let the browser fire "paste" with its clipboard; the key goes to Java after it
        pendingPaste = { vk: vk, m: m };
        setTimeout(function () {           // no paste event (empty clipboard): send the key
          if (pendingPaste) {
            self.push(EV.KEY_DOWN, pendingPaste.vk, 0, pendingPaste.m);
            pendingPaste = null;
            pasteKeySentAt = Date.now();
          }
        }, 150);
        return;
      }
      if (vk === 0 && ch === 0) return;
      self.push(EV.KEY_DOWN, vk, ch, m);
      e.preventDefault();
    });
    inp.addEventListener('keyup', function (e) {
      var vk = KEYS[e.code] || 0;
      if (vk) self.push(EV.KEY_UP, vk, 0, modifiers(e));
      e.preventDefault();
    });
    inp.addEventListener('paste', function (e) {
      var text = (e.clipboardData || global.clipboardData).getData('text/plain') || '';
      e.preventDefault();
      self.callJava('paste', text);
      // a late paste event after the key was already sent: Java has pasted once
      if (!pendingPaste && Date.now() - pasteKeySentAt < 1000) return;
      var p = pendingPaste || { vk: 0x56, m: MOD.CTRL };
      pendingPaste = null;
      self.push(EV.KEY_DOWN, p.vk, 0, p.m);
      self.push(EV.KEY_UP, p.vk, 0, p.m);
    });
    var typeText = function (text) {
      for (var i = 0; i < text.length;) {
        var cp = text.codePointAt(i);
        self.push(EV.TYPED, cp, 0, 0);
        i += cp > 0xffff ? 2 : 1;
      }
    };
    inp.addEventListener('compositionend', function (e) { if (e.data) typeText(e.data); inp.value = ''; });
    inp.addEventListener('input', function (e) {
      if (e.isComposing) return;
      if (e.inputType === 'insertText' && e.data) typeText(e.data);
      inp.value = '';
    });
    inp.addEventListener('focus', function () { self.push(EV.FOCUS, 1); });
    inp.addEventListener('blur', function () { self.push(EV.FOCUS, 0); });
    focus();
  };

  // ------------------------------------------------------------------ requests from Java
  JFXWasm.prototype._installHandlers = function () {
    var self = this;
    var h = this.handlers;
    h.cursor = function (css) { self.canvas.style.cursor = css || 'default'; };
    h.title = function (t) { if (self.opt.onTitle) self.opt.onTitle(t); else document.title = t; };
    // links from library entries: only web and mail links (no javascript: or data: URLs)
    h.showDocument = function (uri) {
      if (/^(https?|mailto):/i.test(uri)) global.open(uri, '_blank', 'noopener');
      else console.warn('jfxwasm: not opening ' + uri);
    };
    h.clipboardWrite = function (text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function (e) { console.warn('clipboard:', e); });
      }
    };
    h.fileChooser = function (json) {
      if (!self.opt.fileChooser) return '';
      return self.opt.fileChooser(JSON.parse(json));
    };
  };

  // called from libglass_wasm on the browser thread
  JFXWasm.prototype._call = function (id, mptr, aptr) {
    var M = this.M, self = this;
    var method = M.UTF8ToString(mptr), arg = M.UTF8ToString(aptr);
    var done = function (result) {
      if (result === undefined || result === null) { M._jfxwasm_call_done(id, 0); return; }
      var s = String(result), n = M.lengthBytesUTF8(s) + 1, p = M._malloc(n);
      M.stringToUTF8(s, p, n);
      M._jfxwasm_call_done(id, p);
      M._free(p);
    };
    try {
      var fn = self.handlers[method];
      if (!fn) { done(null); return; }
      var r = fn(arg);
      if (r && typeof r.then === 'function') r.then(done, function (e) { console.error(e); done(null); });
      else done(r);
    } catch (e) {
      console.error(e);
      done(null);
    }
  };

  JFXWasm.prototype._post = function (mptr, aptr) {
    var M = this.M;
    var method = M.UTF8ToString(mptr), arg = M.UTF8ToString(aptr);
    M._free(mptr);
    M._free(aptr);
    try {
      var fn = this.handlers[method];
      if (fn) fn(arg);
    } catch (e) {
      console.error(e);
    }
  };

  JFXWasm.EVENTS = EV;
  global.JFXWasm = JFXWasm;
})(typeof globalThis !== 'undefined' ? globalThis : window);
