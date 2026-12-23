/*
 * Parent glue for the embedded Telegram Premium page.
 * Usage: PremiumHost.attach(document.getElementById('tg-premium-frame'), options)
 * Messages are JSON strings {event, ...}, see docs/EMBED.md.
 */
(function () {
  'use strict';

  // The longest wait for the frame's theme_applied before a theme change goes on without it.
  var THEME_WAIT_MS = 300;
  // The page's step-change easing, so the frame's edge moves with its content.
  var RESIZE_EASING = 'cubic-bezier(0.25, 1, 0.5, 1)';

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function themeFromPage() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function attach(frame, opts) {
    opts = opts || {};
    var origin = opts.origin || new URL(frame.getAttribute('src'), location.href).origin;
    var headerOffset = typeof opts.headerOffset === 'number' ? opts.headerOffset : 50;
    var isDark = opts.dark || themeFromPage;
    var ready = false, queue = [], lastDark = null, themeWait = null, visible = null, observers = [];
    // The address the frame was last given.
    var address = new URL(frame.getAttribute('src'), location.href).href;

    function log(dir, d) { if (opts.log) opts.log(dir, d); }

    function post(d) {
      log('out', d);
      var text = JSON.stringify(d);
      if (d.event === 'set_options' && deliverNow(text)) return;
      frame.contentWindow.postMessage(text, origin);
    }

    // A same-origin frame takes set_options synchronously, through its own message handler, so a theme set inside
    // a view transition's update callback is in the new view's first frame even when that callback does not wait
    // for the frame (telegram.org's main-theme.js does not). A cross-origin frame needs the callback to wait.
    function deliverNow(text) {
      if (origin !== location.origin) return false;
      var w = frame.contentWindow;
      w.dispatchEvent(new w.MessageEvent('message', { data: text, origin: origin, source: window }));
      return true;
    }

    function message(event, data) {
      var d = { event: event };
      if (data) for (var k in data) if (has(data, k)) d[k] = data[k];
      return d;
    }

    // State messages are not queued: the full state is sent again on every ready.
    function send(event, data, isState) {
      if (event === 'login_config') updateLoginConfig(data);
      var d = message(event, data);
      if (ready) post(d);
      else if (!isState) queue.push(d);
    }

    function updateLoginConfig(data) {
      if (!data || !/^\d+$/.test(String(data.client_id)) || typeof data.nonce !== 'string') return;
      opts.loginConfig = opts.loginConfig || {};
      opts.loginConfig.client_id = Number(data.client_id);
      opts.loginConfig.nonce = data.nonce;
      if (typeof data.lang === 'string') opts.loginConfig.lang = data.lang;
    }

    // Resolves once the frame has painted the theme, or after THEME_WAIT_MS.
    // A host returns it from its view transition's update callback.
    function syncTheme(force) {
      var dark = !!isDark();
      if (!force && dark === lastDark) {
        return themeWait && themeWait.dark === dark ? themeWait.promise : Promise.resolve();
      }
      lastDark = dark;
      if (themeWait) themeWait.done();
      if (!ready) return Promise.resolve();
      var wait = { dark: dark };
      wait.promise = new Promise(function (resolve) {
        var timer = setTimeout(done, THEME_WAIT_MS);
        function done() {
          clearTimeout(timer);
          if (themeWait === wait) themeWait = null;
          resolve();
        }
        wait.done = done;
      });
      themeWait = wait;
      send('set_options', { options: { dark: dark } }, true);
      return wait.promise;
    }

    // A resize during a running transition starts from the current height.
    var sizeRun = 0, userScrolled = false;
    function onUserScroll() { userScrolled = true; }
    window.addEventListener('wheel', onUserScroll, { passive: true });
    window.addEventListener('touchstart', onUserScroll, { passive: true });

    function jumpTo(y) {
      try { window.scrollTo({ top: y, behavior: 'instant' }); } catch (e) { window.scrollTo(0, y); }
    }

    // With scrollY the frame's height and the page's scroll move on one clock, frame by frame: up when the frame
    // shrinks, so what is under it keeps its place on the screen, and down when a block opens under the fold.
    // A CSS transition and a separate scroll would drift apart, and a frame that only shrinks lets the browser
    // drag the page under the fixed header.
    function resize(h, ms, scrollY) {
      if (!(h > 0) || !isFinite(h)) return;
      ms = Math.min(Math.max(Math.round(ms), 0), 2000);
      h = Math.ceil(h);
      var run = ++sizeRun;
      var scrolls = typeof scrollY === 'number' && isFinite(scrollY) && Math.round(scrollY) !== Math.round(window.pageYOffset);
      var toY = scrolls ? Math.max(0, Math.round(scrollY)) : 0;
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!scrolls || !(ms > 0) || reduce || !window.requestAnimationFrame) {
        // 0 ms, not none: a running transition is then cancelled at once.
        frame.style.transition = 'height ' + (scrolls ? 0 : ms) + 'ms ' + RESIZE_EASING;
        frame.style.height = h + 'px';
        if (scrolls) jumpTo(toY);
        return;
      }
      var fromH = frame.getBoundingClientRect().height, fromY = window.pageYOffset, start = 0, done = false;
      userScrolled = false;
      frame.style.transition = 'height 0ms';
      function apply(p) {
        var e = 1 - Math.pow(1 - p, 4);
        frame.style.height = (p < 1 ? Math.round(fromH + (h - fromH) * e) : h) + 'px';
        // The person's own scroll wins over ours.
        if (!userScrolled) jumpTo(Math.round(fromY + (toY - fromY) * e));
      }
      function step(now) {
        if (run !== sizeRun || done) return;
        if (!start) start = now;
        var p = Math.min(1, (now - start) / ms);
        apply(p);
        if (p < 1) window.requestAnimationFrame(step); else done = true;
      }
      window.requestAnimationFrame(step);
      // A hidden tab runs no frames: the end state must not wait for one.
      setTimeout(function() {
        if (run === sizeRun && !done) { done = true; apply(1); }
      }, ms + 250);
    }

    function sendVisible() {
      if (visible !== null) send('visible', { frame: frame.id, visible: visible }, true);
    }

    // Telegram's own widget values; headerHeight lets the frame keep its content clear of the fixed header.
    function coords() {
      var r = frame.getBoundingClientRect(), de = document.documentElement;
      return {
        frameTop: Math.round(r.top),
        frameHeight: Math.round(r.height),
        scrollTop: Math.round(window.pageYOffset),
        clientWidth: de.clientWidth,
        clientHeight: de.clientHeight,
        scrollHeight: Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0),
        headerHeight: headerOffset
      };
    }

    function scrollToY(y) {
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: Math.max(0, Math.round(y)), behavior: reduce ? 'auto' : 'smooth' });
    }

    function onReady() {
      ready = true;
      var q = queue;
      queue = [];
      syncTheme(true);
      sendVisible();
      if (opts.loginConfig) send('login_config', opts.loginConfig);
      for (var i = 0; i < q.length; i++) post(q[i]);
    }

    function onLogin(d) {
      if (!d.id_token || !opts.verify) return;
      opts.verify(String(d.id_token), function (ok, user) {
        send('verified', { ok: !!ok, user: ok && user ? user : null });
      });
    }

    function onMessage(ev) {
      if (ev.source !== frame.contentWindow || ev.origin !== origin || typeof ev.data !== 'string') return;
      var d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (!d || typeof d.event !== 'string') return;
      if (d.event === 'login_config') updateLoginConfig(d);
      log('in', d);
      switch (d.event) {
        case 'ready': onReady(); break;
        case 'resize': resize(Number(d.height), Number(d.animate) || 0, typeof d.scroll === 'number' ? d.scroll : null); break;
        case 'theme_applied':
          if (themeWait && d.dark === themeWait.dark) themeWait.done();
          break;
        case 'get_coords': post({ event: 'callback', _cb: d._cb, value: coords() }); break;
        case 'scroll_to': scrollToY(Number(d.y) || 0); break;
        case 'login': onLogin(d); break;
      }
      if (opts.onEvent) opts.onEvent(d.event, d);
    }

    function onDarkmode() { syncTheme(false); }

    window.addEventListener('message', onMessage);
    if (!opts.dark) {
      document.addEventListener('darkmode', onDarkmode);
      if (window.MutationObserver) {
        var mo = new MutationObserver(onDarkmode);
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        observers.push(mo);
      }
    }
    if (window.IntersectionObserver) {
      var io = new IntersectionObserver(function (entries) {
        var v = entries[entries.length - 1].isIntersecting;
        if (v === visible) return;
        visible = v;
        sendVisible();
      }, { rootMargin: '-' + headerOffset + 'px 0px 0px 0px' });
      io.observe(frame);
      observers.push(io);
    } else {
      visible = true;
    }

    return {
      send: function (event, data) { send(event, data, false); },
      syncTheme: function () { return syncTheme(false); },
      setSrc: function (src) {
        var url = new URL(src, location.href);
        // An address with a hash that differs from the last one only by it moves the page without loading it:
        // the page stays ready.
        if (url.href.indexOf('#') < 0 || url.href.split('#')[0] !== address.split('#')[0]) {
          ready = false;
          queue = [];
        }
        address = url.href;
        origin = opts.origin || url.origin;
        // The new address replaces the old one in the tab's history: it is not a step to go back from.
        // The frame's src attribute keeps the address it was created with.
        try {
          frame.contentWindow.location.replace(url.href);
        } catch (e) {
          frame.src = src;
        }
      },
      destroy: function () {
        window.removeEventListener('message', onMessage);
        window.removeEventListener('wheel', onUserScroll);
        window.removeEventListener('touchstart', onUserScroll);
        document.removeEventListener('darkmode', onDarkmode);
        for (var i = 0; i < observers.length; i++) observers[i].disconnect();
      }
    };
  }

  window.PremiumHost = { attach: attach };
})();
