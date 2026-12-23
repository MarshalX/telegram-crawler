(function() {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var STEPS = [];
  var THEME_KEY = 'premium-theme';
  var PLAN_KEY = 'premium-plan';
  var GIFT_KEY = 'premium-gift';
  var LOGIN_LIB = 'https://oauth.telegram.org/js/telegram-login.js?6';
  var DEMO_WAIT_MS = 1400;
  // The longest wait for the host's verified before a login counts as failed.
  var VERIFY_WAIT_MS = 15000;
  var RTL_LANGS = ['ar', 'fa', 'he', 'ur'];
  // The wipe of ads.telegram.org: 800 ms to dark, 500 ms to light, ease-out quint.
  var WIPE_DARK_MS = 800;
  var WIPE_LIGHT_MS = 500;
  var WIPE_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';
  // A step change: the arriving body starts once the leaving one has faded, so two steps are never in view at once.
  var STEP_OUT_MS = 140;
  var STEP_GAP_MS = STEP_OUT_MS;
  var STEP_IN_MS = 210;
  var STEP_MS = STEP_GAP_MS + STEP_IN_MS;
  var EASE_OUT = 'cubic-bezier(0.25, 1, 0.5, 1)';
  var EASE_IN = 'cubic-bezier(0.5, 0, 0.75, 0)';
  var LIST_MS = 380;
  var LIST_ROW_MS = 220;
  var LIST_STAGGER_MS = 24;
  var LIST_RESIZE_MS = 240;
  var SWAP_OUT_MS = 120;
  var SWAP_IN_MS = 220;
  var GLOW_MS = 560;
  // The space kept above a block that is scrolled into view.
  var REVEAL_GAP = 16;
  var USER_KEY = 'premium-user';
  var PAY_KEY = 'premiumWebPayment';
  var DONE_KEY = 'premium-done';
  var PAY_POLL_MS = 1500;
  var PAY_MESSAGE_MAX = 32768;
  var DEMO_ORDERS_KEY = 'premiumWebDemo';
  var DEMO_BANK_KEY = 'premiumWebDemoBank';
  var DEMO_API_MS = 500;

  var params = readParams(location.search);
  var embedded = params.embed === '1';
  var script = doc.currentScript;

  // The kit's 3D script reads this at load time; derive it from this file's own address.
  if (!window.PMA_ASSETS_BASE && script && script.src) {
    window.PMA_ASSETS_BASE = script.src.replace(/js\/[^\/]*$/, 'resources/premiumbot/3d/');
  }

  function readParams(search) {
    var out = {};
    search.replace(/^\?/, '').split('&').forEach(function(pair) {
      if (!pair) {
        return;
      }
      var at = pair.indexOf('=');
      var key = at < 0 ? pair : pair.slice(0, at);
      var value = at < 0 ? '' : pair.slice(at + 1);
      try {
        out[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, ' '));
      } catch (e) {}
    });
    return out;
  }

  function store(kind, key, value) {
    try {
      var s = window[kind];
      if (value === undefined) {
        return s.getItem(key);
      }
      if (value === null) {
        s.removeItem(key);
      } else {
        s.setItem(key, value);
      }
    } catch (e) {}
    return null;
  }

  function media(query) {
    return typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
  }

  function listen(query, fn) {
    if (!query) {
      return;
    }
    if (query.addEventListener) {
      query.addEventListener('change', fn);
    } else if (query.addListener) {
      query.addListener(fn);
    }
  }

  var darkQuery = media('(prefers-color-scheme: dark)');
  var motionQuery = media('(prefers-reduced-motion: reduce)');

  function reducedMotion() {
    return !!(motionQuery && motionQuery.matches);
  }

  /* Theme: applied before the body paints. */

  var themeChoice = embedded ? null : store('localStorage', THEME_KEY);
  if (themeChoice !== 'dark' && themeChoice !== 'light') {
    themeChoice = null;
  }
  var paramDark = params.dark === '1' ? true : params.dark === '0' ? false : null;

  function wantedDark() {
    if (embedded) {
      return paramDark === true;
    }
    if (themeChoice) {
      return themeChoice === 'dark';
    }
    if (paramDark !== null) {
      return paramDark;
    }
    return !!(darkQuery && darkQuery.matches);
  }

  function setDark(dark) {
    if (root.classList.contains('theme-dark') === dark && root.hasAttribute('data-theme')) {
      return;
    }
    root.classList.add('is-theming');
    root.classList.toggle('theme-dark', dark);
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    var toggle = doc.querySelector('.js-theme');
    if (toggle) {
      toggle.setAttribute('aria-pressed', dark ? 'true' : 'false');
    }
    afterPaint(function() {
      if (!wipe) {
        root.classList.remove('is-theming');
      }
    });
  }

  function afterPaint(fn) {
    requestAnimationFrame(function() {
      requestAnimationFrame(fn);
    });
  }

  var wipe = null;

  // The switch of ads.telegram.org (promote-theme.js, doToggle): only the old view animates and stays on top.
  // To dark a hole grows in it from the switch; to light it shrinks into the switch. A new click skips a running wipe.
  function wipeTheme(dark) {
    var toggle = doc.querySelector('.js-theme');
    if (wipe) {
      // The skipped wipe's update, if it has not run yet, applies the newest choice.
      wipe.want = dark;
      try {
        wipe.vt.skipTransition();
      } catch (e) {}
      if (wipe.anim) {
        wipe.anim.cancel();
      }
    }
    if (dark === root.classList.contains('theme-dark') || !toggle || typeof doc.startViewTransition !== 'function' || reducedMotion()) {
      setDark(dark);
      return;
    }
    var vw = root.clientWidth || window.innerWidth || 1;
    var vh = root.clientHeight || window.innerHeight || 1;
    var box = toggle.getBoundingClientRect();
    var cx = box.width ? box.left + box.width / 2 : vw / 2;
    var cy = box.height ? box.top + box.height / 2 : vh / 2;
    var end = Math.sqrt(Math.pow(Math.max(cx, vw - cx), 2) + Math.pow(Math.max(cy, vh - cy), 2));
    var ref = Math.sqrt(vw * vw + vh * vh) / Math.SQRT2;
    var x = (cx / vw) * 100 + '%';
    var y = (cy / vh) * 100 + '%';
    var state = { want: dark, vt: null, anim: null };
    wipe = state;
    root.classList.add('is-theming');
    root.classList.toggle('is-reveal', dark);
    root.style.setProperty('--wipe-x', x);
    root.style.setProperty('--wipe-y', y);
    var clear = function() {
      if (state.anim) {
        state.anim.cancel();
      }
      if (wipe === state) {
        wipe = null;
        root.classList.remove('is-theming', 'is-reveal');
        root.style.removeProperty('--wipe-x');
        root.style.removeProperty('--wipe-y');
      }
    };
    try {
      state.vt = doc.startViewTransition(function() {
        setDark(state.want);
      });
    } catch (e) {
      clear();
      setDark(dark);
      return;
    }
    state.vt.ready.then(function() {
      if (wipe !== state) {
        return;
      }
      var at = ' at ' + x + ' ' + y + ')';
      state.anim = root.animate(dark ? { '--wipe-hole': ['0px', end * 1.02 + 'px'] } : {
        clipPath: ['circle(' + ((end / ref) * 100 + 1) + '%' + at, 'circle(0%' + at]
      }, {
        duration: dark ? WIPE_DARK_MS : WIPE_LIGHT_MS,
        easing: WIPE_EASE,
        fill: 'forwards',
        pseudoElement: '::view-transition-old(root)'
      });
    }, noop);
    state.vt.finished.then(clear, clear);
  }

  root.classList.add('premiumbot-web');
  root.classList.toggle('is-embed', embedded);
  if (params.lang && /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(params.lang)) {
    root.setAttribute('lang', params.lang);
    if (RTL_LANGS.indexOf(params.lang.split('-')[0].toLowerCase()) >= 0) {
      root.setAttribute('dir', 'rtl');
    }
  }
  setDark(wantedDark());

  if (!embedded) {
    listen(darkQuery, function() {
      if (!themeChoice && paramDark === null) {
        setDark(wantedDark());
      }
    });
  }

  /* Messages to and from the parent page. */

  function metaContent(name) {
    var el = doc.querySelector('meta[name="' + name + '"]');
    return el ? (el.getAttribute('content') || '').trim() : '';
  }

  var parentOrigins = [];

  function readOrigins() {
    metaContent('premium-parent-origins').split(/[\s,]+/).filter(Boolean).forEach(function(entry) {
      // An origin is a scheme, a host and a port, as a message's origin spells it: lower case, no default port.
      // https, or this machine for local work. Anything else is dropped aloud: its page would get no messages.
      var origin = entry.toLowerCase().replace(/^(https:\/\/[^:\/]+):443$/, '$1').replace(/^(http:\/\/[^:\/]+):80$/, '$1');
      if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:[1-9]\d{0,4})?$/.test(origin)) {
        if (window.console && console.warn) {
          console.warn('premium-parent-origins: "' + entry + '" is ignored. Write an origin as https://host or https://host:port, with no path and no slash; http only for localhost and 127.0.0.1.');
        }
      } else if (parentOrigins.indexOf(origin) < 0) {
        parentOrigins.push(origin);
      }
    });
    if (/^https?:/.test(location.origin) && parentOrigins.indexOf(location.origin) < 0) {
      parentOrigins.push(location.origin);
    }
  }

  // A message posted to an origin the parent does not have is dropped by the browser,
  // so posting to every allowed origin delivers it exactly once.
  function post(event, data) {
    if (!embedded) {
      return;
    }
    var message = {};
    Object.keys(data || {}).forEach(function(k) {
      message[k] = data[k];
    });
    message.event = event;
    var text = JSON.stringify(message);
    for (var i = 0; i < parentOrigins.length; i++) {
      try {
        window.parent.postMessage(text, parentOrigins[i]);
      } catch (e) {}
    }
  }

  function track(name, props) {
    post('track', { name: name, props: props || {} });
  }

  var callbacks = {};
  var callbackSeq = 0;

  function request(event, fn) {
    var id = String(++callbackSeq);
    callbacks[id] = fn;
    post(event, { _cb: id });
  }

  function onMessage(e) {
    if (e.source !== window.parent || parentOrigins.indexOf(e.origin) < 0 || typeof e.data !== 'string') {
      return;
    }
    var data;
    try {
      data = JSON.parse(e.data);
    } catch (err) {
      return;
    }
    if (!data || typeof data.event !== 'string') {
      return;
    }
    if (data.event === 'set_options') {
      if (data.options && typeof data.options.dark === 'boolean') {
        var dark = data.options.dark;
        setDark(dark);
        afterPaint(function() {
          post('theme_applied', { dark: dark });
        });
      }
    } else if (data.event === 'login_config') {
      configureLogin(data);
    } else if (data.event === 'verified') {
      onVerified(data);
    } else if (data.event === 'visible') {
      setVisible(data.visible !== false && data.value !== false);
    } else if (data.event === 'callback' && callbacks[data._cb]) {
      var fn = callbacks[data._cb];
      delete callbacks[data._cb];
      fn(data.value || null);
    }
  }

  /* Page state */

  var ui = {};
  var strings = {};
  var current = null;
  var firstStep = '';
  var lastHeight = -1;

  function t(key, values) {
    var text = strings[key] || '';
    if (values) {
      Object.keys(values).forEach(function(k) {
        text = text.split('{' + k + '}').join(values[k]);
      });
    }
    return text;
  }

  function announce(text) {
    if (!ui.live || !text) {
      return;
    }
    ui.live.textContent = '';
    setTimeout(function() {
      ui.live.textContent = text;
    }, 60);
  }

  // With animate (ms) the parent eases the frame's height over that time instead of jumping.
  function measure(animate) {
    // Before the first step is shown the page has no height of its own yet.
    if (!ui.page || !current) {
      return;
    }
    var height = Math.ceil(ui.page.getBoundingClientRect().height);
    if (height !== lastHeight) {
      var fields = { height: height };
      // The first height sets the frame up; there is nothing to ease from.
      if (animate > 0 && lastHeight >= 0) {
        fields.animate = animate;
      }
      lastHeight = height;
      post('resize', fields);
    }
  }

  function noop() {}

  function canAnimate(el) {
    return !reducedMotion() && typeof el.animate === 'function';
  }

  function drop(el, key) {
    var anim = el[key];
    if (anim) {
      el[key] = null;
      anim.cancel();
    }
  }

  function fade(el, on, ms) {
    var from = el.hidden ? 0 : parseFloat(getComputedStyle(el).opacity);
    var to = on ? 1 : 0;
    drop(el, 'pwFade');
    el.hidden = false;
    if (!ms || from === to || !canAnimate(el)) {
      el.hidden = !on;
      return;
    }
    var anim = el.animate([{ opacity: from }, { opacity: to }], {
      duration: Math.max(40, ms * Math.abs(to - from)),
      easing: 'ease',
      fill: 'forwards'
    });
    el.pwFade = anim;
    anim.finished.then(function() {
      if (el.pwFade === anim) {
        el.pwFade = null;
        el.hidden = !on;
        anim.cancel();
      }
    }, noop);
  }

  /* Steps */

  function stepFromHash() {
    var name = location.hash.replace(/^#/, '');
    return STEPS.indexOf(name) >= 0 ? name : null;
  }

  function motionOf(el) {
    var style = getComputedStyle(el);
    var m = /matrix(3d)?\(([^)]+)\)/.exec(style.transform);
    var v = m ? m[2].split(',') : null;
    return { opacity: parseFloat(style.opacity), y: v ? parseFloat(v[m[1] ? 13 : 5]) || 0 : 0 };
  }

  function rise(y) {
    return 'translateY(' + y + 'px)';
  }

  // Every change starts from the element's current look, so an interrupted change never jumps.
  function leaveStep(el, dir) {
    var now = el.hidden ? null : motionOf(el);
    drop(el, 'pwStep');
    el.classList.remove('is-arriving');
    if (!now || now.opacity <= 0) {
      el.hidden = true;
      el.classList.remove('is-leaving');
      return;
    }
    el.classList.add('is-leaving');
    var anim = el.animate([
      { opacity: now.opacity, transform: rise(now.y) },
      { opacity: 0, transform: rise(-8 * dir) }
    ], { duration: Math.max(40, STEP_OUT_MS * now.opacity), easing: EASE_IN, fill: 'forwards' });
    el.pwStep = anim;
    anim.finished.then(function() {
      if (el.pwStep === anim) {
        el.pwStep = null;
        el.hidden = true;
        el.classList.remove('is-leaving');
        anim.cancel();
      }
    }, noop);
  }

  function enterStep(el, dir) {
    var fresh = el.hidden;
    var now = fresh ? { opacity: 0, y: 12 * dir } : motionOf(el);
    drop(el, 'pwStep');
    el.classList.remove('is-leaving');
    // No press lands on a body that is still arriving: the second press of a double press stays on nothing.
    el.classList.add('is-arriving');
    el.hidden = false;
    var anim = el.animate([
      { opacity: now.opacity, transform: rise(now.y) },
      { opacity: 1, transform: rise(0) }
    ], { duration: STEP_IN_MS, delay: fresh ? STEP_GAP_MS : 0, easing: EASE_OUT, fill: 'backwards' });
    el.pwStep = anim;
    anim.finished.then(function() {
      if (el.pwStep === anim) {
        el.pwStep = null;
        el.classList.remove('is-arriving');
        anim.cancel();
      }
    }, noop);
  }

  function setStep(el, on) {
    drop(el, 'pwStep');
    el.classList.remove('is-leaving');
    el.classList.remove('is-arriving');
    el.hidden = !on;
  }

  var stepHooks = {};

  function onStep(name, hooks) {
    if (!hooks) {
      return;
    }
    (stepHooks[name] = stepHooks[name] || []).push(hooks);
    if (name === current && typeof hooks.enter === 'function') {
      hooks.enter(ui.stepByName[name]);
    }
  }

  function runHooks(name, kind) {
    (stepHooks[name] || []).forEach(function(hooks) {
      if (typeof hooks[kind] === 'function') {
        try {
          hooks[kind](ui.stepByName[name]);
        } catch (e) {
          setTimeout(function() {
            throw e;
          });
        }
      }
    });
  }

  function guardStep(name) {
    var credited = !!store('sessionStorage', DONE_KEY);
    // Done says the payment went through: only a payment credited in this tab leads there.
    if (name === 'done' && !credited) {
      return 'premium';
    }
    // After that payment there is nothing left to choose or to pay.
    if (credited && name !== 'done' && name !== 'premium') {
      return 'done';
    }
    if (name === 'premium' || name === 'done') {
      return name;
    }
    // A list that stood stays in view while the server is asked for it again. Nothing is ordered until then.
    var held = login.state === 'signed' && plans.status === 'checking' && plans.held;
    // The steps after Login show what the server offers the account: until it has answered, the page waits
    // on Login.
    if (!held && !(login.state === 'signed' && plans.status === 'ok')) {
      return 'login';
    }
    // Login has nothing left to show once the answer is there.
    if (name === 'login') {
      name = 'choice';
    }
    if (held && name === 'pay') {
      name = 'plans';
    }
    if (name === 'plans' || name === 'pay') {
      if (!plans.can[plans.purpose]) {
        name = 'choice';
      } else if (plans.purpose === 'gift' && !gift.recipient) {
        // A gift's plans are shown once it has a recipient.
        name = 'recipient';
      }
    }
    if (name === 'recipient' && !plans.can.gift) {
      name = 'choice';
    }
    // An account that is offered subscriptions only has nothing to choose between.
    if (name === 'choice' && plans.can.subscribe && !plans.can.gift) {
      name = 'plans';
    }
    return name;
  }

  // A change to a shorter step: the steps keep their height until the leaving body has faded, so nothing under
  // them moves up and the edge of a frame never cuts what is still in view. The shorter height follows as one
  // message.
  var heldTurn = 0;

  function holdHeight(from, gone) {
    var turn = ++heldTurn;
    ui.stepsBox.style.minHeight = '';
    if (!(from > ui.stepsBox.getBoundingClientRect().height)) {
      return false;
    }
    ui.stepsBox.style.minHeight = from + 'px';
    var release = function() {
      if (turn === heldTurn) {
        ui.stepsBox.style.minHeight = '';
        measure(STEP_IN_MS);
      }
    };
    Promise.all(gone).then(release, release);
    return true;
  }

  function show(name, byUser) {
    var allowed = guardStep(name);
    if (allowed !== name) {
      keep(allowed);
      name = allowed;
    }
    var to = ui.stepByName && ui.stepByName[name];
    if (!to || name === current) {
      return;
    }
    var prev = current;
    var index = STEPS.indexOf(name);
    var dir = index >= STEPS.indexOf(prev) ? 1 : -1;
    var animate = !!prev && !!byUser && canAnimate(to);
    // What is in view, measured before the leaving body goes out of flow.
    var from = animate ? ui.stepsBox.getBoundingClientRect().height : 0;
    current = name;
    root.setAttribute('data-step', name);
    fade(ui.back, index > 0 && name !== 'done', animate ? STEP_MS : 0);
    var gone = [];
    ui.steps.forEach(function(el) {
      if (el !== to) {
        if (animate) {
          leaveStep(el, dir);
          if (el.pwStep) {
            gone.push(el.pwStep.finished);
          }
        } else {
          setStep(el, false);
        }
      }
    });
    if (animate) {
      enterStep(to, dir);
    } else {
      setStep(to, true);
    }
    // Hooks run first, so what they put into the arriving body is in the one height message.
    if (prev) {
      runHooks(prev, 'leave');
    }
    runHooks(name, 'enter');
    // The leaving body is out of flow, so the arriving height is known now: one message per change.
    if (!holdHeight(from, gone)) {
      measure(animate ? STEP_MS : 0);
    }
    arrived(to, byUser);
    post('step', { name: name });
    track('step_view', { step: name });
  }

  function arrived(el, byUser) {
    if (!byUser) {
      return;
    }
    var lead = el.querySelector('.js-step-lead');
    if (el === ui.stepByName.plans && plans.focusLine && !ui.plansLine.hidden) {
      lead = ui.plansLine;
    }
    plans.focusLine = false;
    if (lead) {
      // An empty username field takes the caret: typing is all there is to do on that step.
      var target = el === ui.stepByName.recipient && !ui.recipientInput.value ? ui.recipientInput : lead;
      try {
        target.focus({ preventScroll: true });
      } catch (e) {
        target.focus();
      }
      // On Login a failed or blocked list is what there is to hear, not the invitation to log in.
      var status = el === ui.stepByName.login && login.state === 'signed' ? plans.status : '';
      announce(status === 'blocked' ? ui.blockedText.textContent : status === 'failed' ? ui.status.textContent : lead.textContent);
    }
    revealTop();
  }

  function revealTop() {
    if (!embedded) {
      var head = ui.page.getBoundingClientRect().top;
      if (head < 0) {
        scrollPage(window.pageYOffset + head);
      }
      return;
    }
    if (window.parent === window) {
      return;
    }
    request('get_coords', function(value) {
      if (!value || typeof value.frameTop !== 'number') {
        return;
      }
      var header = typeof value.headerHeight === 'number' ? value.headerHeight : 0;
      if (value.frameTop < header) {
        post('scroll_to', { y: Math.max(0, Math.round((value.scrollTop || 0) + value.frameTop - header)) });
      }
    });
  }

  // Brings a block that has just opened into view, its top a step under the top of the view. Inside a site
  // the frame's height and the parent's scroll go in one message, so they move on one clock.
  function reveal(el) {
    var rect = el.getBoundingClientRect();
    if (!embedded) {
      if (rect.top < REVEAL_GAP || rect.bottom > window.innerHeight) {
        scrollPage(window.pageYOffset + rect.top - REVEAL_GAP);
      }
      return;
    }
    if (window.parent === window) {
      return;
    }
    request('get_coords', function(value) {
      if (!value || typeof value.frameTop !== 'number' || !el.offsetParent) {
        return;
      }
      rect = el.getBoundingClientRect();
      var header = typeof value.headerHeight === 'number' ? value.headerHeight : 0;
      var top = value.frameTop + rect.top;
      if (top >= header + REVEAL_GAP && (!value.clientHeight || top + rect.height <= value.clientHeight)) {
        return;
      }
      var fields = {
        height: Math.ceil(ui.page.getBoundingClientRect().height),
        scroll: Math.max(0, Math.round((value.scrollTop || 0) + top - header - REVEAL_GAP))
      };
      if (canAnimate(el)) {
        fields.animate = STEP_MS;
      }
      lastHeight = fields.height;
      post('resize', fields);
    });
  }

  function scrollPage(y) {
    try {
      window.scrollTo({ top: y, behavior: reducedMotion() ? 'auto' : 'smooth' });
    } catch (e) {
      window.scrollTo(0, y);
    }
  }

  /* History */

  // The entry in view: its place among the entries this page has made, and whether the page has changed its
  // step in place.
  var place = 0;
  var turned = false;
  // The address as the page last wrote or answered it.
  var address = '';
  // The length of the tab's history as the page last saw it: a longer one tells a new entry from a replaced one.
  var entries = history.length;
  // Passes in a row. No chain of them is longer than the history, so the count ends one that goes back and forth.
  var passes = 0;

  // Writes the step into the entry in view.
  function keep(name) {
    try {
      history.replaceState({ step: name, place: place, turned: turned }, '', '#' + name);
    } catch (e) {}
    address = location.href;
  }

  // A step forward that the person takes: a new entry.
  function go(name) {
    if (!ui.stepByName || !ui.stepByName[name] || name === current || guardStep(name) === current) {
      return;
    }
    try {
      history.pushState({ step: name, place: place + 1, turned: false }, '', '#' + name);
    } catch (e) {
      location.hash = name;
      return;
    }
    place += 1;
    turned = false;
    address = location.href;
    entries = history.length;
    show(name, true);
  }

  // A step with no new entry: the Back button, Change, a login that has ended, a paid order, a plan that is
  // gone. The entry in view takes the step. The page never moves through the tab's history by itself: that
  // history also holds the entries of the site around the page and of a payment frame inside it.
  function moveTo(name) {
    name = guardStep(name);
    if (!ui.stepByName || !ui.stepByName[name] || name === current) {
      return;
    }
    turned = true;
    keep(name);
    show(name, true);
  }

  function goBack() {
    var back = {
      // The steps after Login are shown only to a logged-in account, so the way back skips Login.
      choice: 'premium',
      recipient: 'choice',
      plans: plans.purpose === 'gift' ? 'recipient' : plans.can.gift ? 'choice' : 'premium',
      pay: 'plans'
    };
    moveTo(back[current] || 'premium');
  }

  // The browser's Back and Forward, and a hash typed or followed.
  function onHistory(e) {
    // A step through the history fires popstate and then hashchange: the first has answered it.
    if (e.type === 'hashchange' && location.href === address) {
      return;
    }
    // The event carries the entry's own state; history.state can lag behind a step through the history.
    var state = e.type === 'popstate' ? e.state : history.state;
    var known = !!state && typeof state.place === 'number';
    var way = known ? state.place - place : 0;
    // An entry the page made says which step it holds. Its address can lag: stepping forward into an entry that a
    // payment form's own entry was made from, WebKit leaves the address of the entry just left.
    var name = guardStep((known && STEPS.indexOf(state.step) >= 0 ? state.step : stepFromHash()) || 'premium');
    // An entry that would show nothing new is passed over in the direction of travel, so one press always
    // changes what is in view. Below an entry the page has turned, an entry with the same or a later step is
    // what a step taken in place has left behind: going back passes over it as well.
    var passed = way < 0 && turned ? STEPS.indexOf(name) >= STEPS.indexOf(current) : way !== 0 && name === current;
    if (passes > history.length) {
      passed = false;
    }
    passes = passed ? passes + 1 : 0;
    if (known) {
      place = state.place;
      turned = passed || !!state.turned;
    } else {
      // An entry the page did not make. A new one stands after the entry the page was on. One that took that
      // entry's place, as a link to the address in view does, keeps its place.
      if (history.length > entries) {
        place += 1;
        turned = false;
      }
      keep(name);
    }
    entries = history.length;
    address = location.href;
    if (passed) {
      keep(current);
      history.go(way < 0 ? -1 : 1);
      return;
    }
    if (stepFromHash() !== name) {
      keep(name);
    }
    show(name, true);
  }

  /* Premium step */

  var list = { open: false, anims: null };

  function listRows() {
    var rows = Array.prototype.slice.call(ui.chips.querySelectorAll('.is-extra'));
    rows.push(ui.more, ui.moreCta);
    return rows;
  }

  function layoutList(open) {
    ui.chips.classList.toggle('is-open', open);
    ui.more.textContent = open ? t('less') : t('more');
    ui.moreCta.hidden = !open;
  }

  function endList() {
    (list.anims || []).forEach(function(anim) {
      anim.cancel();
    });
    list.anims = null;
  }

  // Where the parent's scroll ends once the list is closed: the short page whole under the header when it fits
  // the view, else its end at the end of the view, and never past the end of the host's document.
  function closedScroll(value, closed) {
    var scrollTop = value.scrollTop || 0;
    var view = value.clientHeight || 0;
    var frame = scrollTop + value.frameTop;
    var header = typeof value.headerHeight === 'number' ? value.headerHeight : 0;
    var y = Math.max(frame - header, frame + closed - view);
    if (typeof value.scrollHeight === 'number' && typeof value.frameHeight === 'number') {
      y = Math.min(y, value.scrollHeight - (value.frameHeight - closed) - view);
    }
    y = Math.max(0, Math.round(y));
    return y < scrollTop ? y : null;
  }

  // Closing a long list inside a site: the frame shrinks and the parent scrolls on one clock while the rows fade,
  // so what is under the frame keeps its place on the screen and the top of the page comes into view.
  // Left to the browser, the shrinking frame drags the page under the site's header.
  function settleClosedList(ms) {
    if (window.parent === window) {
      return;
    }
    layoutList(false);
    var closed = Math.ceil(ui.page.getBoundingClientRect().height);
    layoutList(true);
    request('get_coords', function(value) {
      if (list.open || !value || typeof value.frameTop !== 'number') {
        return;
      }
      var fields = { height: closed };
      if (ms > 0) {
        fields.animate = ms;
      }
      var y = closedScroll(value, closed);
      if (y !== null) {
        fields.scroll = y;
      }
      lastHeight = closed;
      post('resize', fields);
    });
  }

  // Rows rise in by visual row, all on one shared clock, so closing is the same timeline run backwards
  // and an interruption reverses from wherever it is.
  function setFeaturesOpen(open) {
    if (open === list.open) {
      return;
    }
    list.open = open;
    ui.more.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (list.anims) {
      // The rate is set at once; reverse() would leave it pending until the next frame.
      list.anims.forEach(function(anim) {
        anim.playbackRate = -anim.playbackRate;
      });
      // The frame may already be on its way to the other height.
      if (open) {
        measure(LIST_RESIZE_MS);
      } else if (embedded) {
        settleClosedList(LIST_MS);
      }
      return;
    }
    drop(ui.more, 'pwFade');
    if (!canAnimate(ui.chips)) {
      if (!open && embedded) {
        settleClosedList(0);
        layoutList(false);
        // A host that does not answer still gets the new height.
        setTimeout(measure, 200);
        return;
      }
      layoutList(open);
      measure();
      return;
    }
    if (open) {
      layoutList(true);
    } else if (embedded) {
      settleClosedList(LIST_MS);
    } else {
      var base = ui.chips.querySelectorAll('.pw-chip:not(.is-extra)');
      var last = base[base.length - 1] || ui.chips;
      var bottom = window.pageYOffset + last.getBoundingClientRect().bottom + 16 + ui.more.offsetHeight + 40;
      if (bottom - window.innerHeight < window.pageYOffset) {
        scrollPage(Math.max(0, bottom - window.innerHeight));
      }
    }
    var rows = listRows();
    var tops = [];
    rows.forEach(function(el) {
      if (tops.indexOf(el.offsetTop) < 0) {
        tops.push(el.offsetTop);
      }
    });
    tops.sort(function(a, b) {
      return a - b;
    });
    var maxDelay = LIST_MS - LIST_ROW_MS;
    list.anims = rows.map(function(el) {
      var delay = Math.min(tops.indexOf(el.offsetTop) * LIST_STAGGER_MS, maxDelay);
      var a = delay / LIST_MS;
      var b = (delay + LIST_ROW_MS) / LIST_MS;
      var anim = el.animate([
        { offset: 0, opacity: 0, transform: rise(12) },
        { offset: a, opacity: 0, transform: rise(12), easing: EASE_OUT },
        { offset: b, opacity: 1, transform: rise(0) },
        { offset: 1, opacity: 1, transform: rise(0) }
      ], { duration: LIST_MS, fill: 'both' });
      if (!open) {
        anim.playbackRate = -1;
        anim.currentTime = LIST_MS;
      }
      return anim;
    });
    if (open) {
      measure(LIST_RESIZE_MS);
    }
    list.anims[list.anims.length - 1].finished.then(function() {
      var opened = list.open;
      endList();
      if (!opened) {
        layoutList(false);
        measure(LIST_RESIZE_MS);
        // The toggle stays focusable: it fades back in at its new place instead of being hidden.
        drop(ui.more, 'pwFade');
        var back = ui.more.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease' });
        ui.more.pwFade = back;
        back.finished.then(function() {
          if (ui.more.pwFade === back) {
            ui.more.pwFade = null;
          }
        }, noop);
      }
    }, noop);
  }

  /* Plans */

  function selectedPlan() {
    for (var i = 0; i < ui.plans.length; i++) {
      if (ui.plans[i].checked) {
        return ui.plans[i];
      }
    }
    return ui.plans[0];
  }

  function onPlanChange(e) {
    store('sessionStorage', PLAN_KEY, e.target.value);
    track('plan_chosen', { plan: e.target.value });
  }

  /* Account plans: the server owns the list; it is asked for after login and shown on Plans */

  var PLAN_FIELDS = ['id', 'name', 'summary', 'price', 'per_month', 'discount'];

  var plans = {
    sample: [],
    template: null,
    badge: null,
    account: false,
    status: 'none',
    seq: 0,
    ownsStatus: false,
    recheck: '',
    held: false,
    focusLine: false,
    resume: '',
    // What the page is selling: a subscription for the account, or a gift. The cells hold that purpose's list.
    purpose: 'subscribe',
    shown: '',
    can: { subscribe: false, gift: false },
    lists: { subscribe: null, gift: null },
    blocked: null
  };

  var gift = {
    recipient: null,
    seq: 0,
    busy: false
  };

  function text(value) {
    return typeof value === 'string' ? value : typeof value === 'number' && isFinite(value) ? String(value) : '';
  }

  function cellOf(radio) {
    return radio.closest('.cell');
  }

  function cellInfo(radio) {
    var cell = cellOf(radio);
    var part = function(sel) {
      var el = cell.querySelector(sel);
      return el ? el.textContent : '';
    };
    return {
      id: radio.value,
      name: radio.getAttribute('data-plan-name') || '',
      summary: radio.getAttribute('data-summary') || '',
      price: radio.getAttribute('data-price') || '',
      per_month: part('.plan-month'),
      discount: part('.badge'),
      best: cell.classList.contains('is-best')
    };
  }

  // A list is shown only when every plan has an id and a name and no id comes twice.
  function readPlans(list) {
    if (!Array.isArray(list) || !list.length) {
      return null;
    }
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i] || {};
      var plan = {};
      PLAN_FIELDS.forEach(function(key) {
        plan[key] = text(item[key]);
      });
      plan.id = plan.id.trim();
      plan.selected = item.selected === true;
      plan.best = item.best === true;
      if (!plan.id || !plan.name || seen[plan.id]) {
        return null;
      }
      seen[plan.id] = true;
      out.push(plan);
    }
    return out;
  }

  function samePlans(a, b, keys) {
    return a.length === b.length && a.every(function(plan, i) {
      return keys.every(function(key) {
        return plan[key] === b[i][key];
      });
    });
  }

  function hasPlan(list, id) {
    return list.some(function(plan) {
      return plan.id === id;
    });
  }

  function fillCell(cell, plan) {
    var radio = cell.querySelector('.js-plan-option');
    radio.value = plan.id;
    radio.setAttribute('data-plan-name', plan.name);
    radio.setAttribute('data-price', plan.price);
    radio.setAttribute('data-summary', plan.summary);
    [['.plan-title', plan.name], ['.plan-total', plan.summary], ['.plan-month', plan.per_month]].forEach(function(pair) {
      var el = cell.querySelector(pair[0]);
      if (el) {
        el.textContent = pair[1];
      }
    });
    // The billed total is spelled out only where it differs from the price per month.
    var total = cell.querySelector('.plan-total');
    if (total) {
      total.hidden = !plan.summary || plan.price === plan.per_month;
    }
    var amounts = cell.querySelector('.plan-amounts');
    if (amounts) {
      amounts.hidden = !plan.per_month;
    }
    cell.classList.toggle('is-best', plan.best === true);
    var badge = cell.querySelector('.badge');
    var title = cell.querySelector('.plan-title');
    if (plan.discount && title) {
      if (!badge) {
        badge = plans.badge.cloneNode(false);
        title.parentNode.insertBefore(badge, title.nextSibling);
      }
      badge.textContent = plan.discount;
    } else if (badge) {
      badge.parentNode.removeChild(badge);
    }
  }

  // New cells are clones of the template's first cell, so the markup stays the one source of their shape.
  function writeCells(list, chosen) {
    if (!samePlans(list, ui.plans.map(cellInfo), ['id'])) {
      ui.plans.forEach(function(radio) {
        var cell = cellOf(radio);
        cell.parentNode.removeChild(cell);
      });
      ui.plans = list.map(function() {
        var cell = plans.template.cloneNode(true);
        ui.planBody.appendChild(cell);
        return cell.querySelector('.js-plan-option');
      });
    }
    list.forEach(function(plan, i) {
      fillCell(cellOf(ui.plans[i]), plan);
    });
    var radio = planRadio(chosen) || ui.plans[0];
    radio.checked = true;
    store('sessionStorage', PLAN_KEY, radio.value);
  }

  // Changes on the step in view fade out and back in around the rewrite; the frame eases to the new height.
  function swap(els, step, fn) {
    var live = current === step && canAnimate(els[0]);
    var from = els.map(function(el) {
      var opacity = el.hidden ? 1 : parseFloat(getComputedStyle(el).opacity);
      drop(el, 'pwSwap');
      return opacity;
    });
    if (!live) {
      fn();
      measure();
      return;
    }
    var outs = els.map(function(el, i) {
      el.pwSwap = el.animate([{ opacity: from[i] }, { opacity: 0 }], {
        duration: Math.max(40, SWAP_OUT_MS * from[i]),
        easing: EASE_IN,
        fill: 'forwards'
      });
      return el.pwSwap;
    });
    outs[0].finished.then(function() {
      if (els[0].pwSwap !== outs[0]) {
        return;
      }
      fn();
      measure(SWAP_IN_MS);
      els.forEach(function(el, i) {
        var back = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SWAP_IN_MS, easing: EASE_OUT });
        outs[i].cancel();
        el.pwSwap = back;
        back.finished.then(function() {
          if (el.pwSwap === back) {
            el.pwSwap = null;
          }
        }, noop);
      });
    }, noop);
  }

  function loginParts() {
    return [ui.status, ui.plansRetry, ui.blocked];
  }

  function setLine(el, value) {
    if (value) {
      el.textContent = value;
    }
    el.hidden = !value;
  }

  // Login shows what the account's list is waiting on. While a failed or blocked account is asked again,
  // its state stays in view until the answer.
  function renderAccount() {
    var checking = login.state === 'signed' && plans.status === 'checking';
    var status = login.state !== 'signed' ? 'none' : checking && plans.recheck ? plans.recheck : plans.status;
    var busy = checking ? 'true' : 'false';
    ui.blocked.hidden = status !== 'blocked';
    ui.plansRetry.hidden = status !== 'failed';
    ui.plansRetry.disabled = checking;
    ui.plansRetry.setAttribute('aria-busy', busy);
    // Continue waits with the list. It stays in the tab order, so the focus is not lost.
    ui.purchase.setAttribute('aria-disabled', busy);
    ui.purchase.setAttribute('aria-busy', busy);
    if (status === 'failed' || status === 'checking') {
      ui.status.textContent = t(status === 'failed' ? 'plans-failed' : 'plans-loading');
      ui.status.hidden = false;
      ui.status.classList.toggle('is-error', status === 'failed');
    } else if (plans.ownsStatus) {
      ui.status.textContent = '';
      ui.status.hidden = true;
      ui.status.classList.remove('is-error');
    }
    plans.ownsStatus = status === 'failed' || status === 'checking';
  }

  function renderBlocked(blocked) {
    var url = text(blocked.url);
    var label = text(blocked.url_text) || t('plans-more');
    var link = /^https:\/\//i.test(url);
    ui.blockedText.textContent = text(blocked.text);
    ui.blockedLink.hidden = !link;
    if (link) {
      ui.blockedLink.setAttribute('href', url);
      ui.blockedLink.textContent = label;
    } else {
      ui.blockedLink.removeAttribute('href');
    }
  }

  // Sign-out, or a login as another account: the lists on the page are nobody's until the next answer.
  function resetPlans() {
    plans.seq++;
    plans.resume = '';
    plans.account = false;
    plans.held = false;
    plans.status = 'none';
    plans.recheck = '';
    plans.ownsStatus = false;
    plans.shown = '';
    plans.can = { subscribe: false, gift: false };
    plans.lists = { subscribe: null, gift: null };
    plans.blocked = null;
    setLine(ui.plansLine, '');
    setLine(ui.plansNotice, '');
    // The steps after Login show an account's own offers: without them the page waits on Login.
    if (current === 'choice' || current === 'recipient' || current === 'plans' || current === 'pay') {
      moveTo('login');
    }
  }

  function refreshPlans(why) {
    var seq = ++plans.seq;
    plans.recheck = plans.status === 'failed' || plans.status === 'blocked' ? plans.status : '';
    plans.held = plans.status === 'ok';
    plans.status = 'checking';
    renderAccount();
    api('getPlans', {}, function(result) {
      if (seq === plans.seq && login.state === 'signed') {
        reconcile(result || {}, why);
      }
    });
  }

  function reconcile(result, why) {
    var blocked = result.ok && result.blocked && typeof result.blocked === 'object' ? result.blocked : null;
    var lists = {
      // A blocked account is offered no subscription, whatever list comes with the answer.
      subscribe: result.ok && !blocked ? readPlans(result.plans) : null,
      gift: result.ok ? readPlans(result.gift_plans) : null
    };
    var can = { subscribe: !!lists.subscribe, gift: !!lists.gift };
    // The cells hold the list of the purpose under way. An account that may not buy for it gets the other.
    var purpose = can[plans.purpose] ? plans.purpose : can.subscribe ? 'subscribe' : can.gift ? 'gift' : plans.purpose;
    var switched = purpose !== plans.purpose;
    // The username step is the gift's first: gifts withdrawn while it is in view end it before the purpose was set.
    var left = current === 'recipient' && !can.gift;
    // A gift under way that the server has stopped offering: Plans says so above the subscriptions.
    var gone = can.subscribe && (left || (switched && purpose === 'subscribe'));
    if (switched) {
      // The chosen plan belonged to the other list.
      store('sessionStorage', PLAN_KEY, null);
      if (purpose === 'gift') {
        // The account did not choose this gift: its recipient is asked for again.
        gift.recipient = null;
      }
    }
    var list = lists[purpose];
    // The first list of an account is written as it comes; a later one is compared with the list in view.
    var first = !plans.account || plans.shown !== purpose;
    var chosen = first ? store('sessionStorage', PLAN_KEY) : selectedPlan().value;
    var reason = 'failed';
    if (list) {
      reason = first ? 'loaded' : samePlans(list, ui.plans.map(cellInfo), PLAN_FIELDS.concat('best')) ? 'same' : hasPlan(list, chosen) ? 'updated' : 'replaced';
    } else if (blocked && text(blocked.text)) {
      reason = 'blocked';
    }
    var ok = reason !== 'failed' && reason !== 'blocked';
    // A plan chosen before a reload that the list no longer has: the account chooses again on Plans.
    var lost = reason === 'loaded' && !!chosen && !hasPlan(list, chosen);
    // The line speaks of the price, so it shows only when the chosen plan's own texts changed. A list that
    // changed around an untouched choice is rewritten quietly and goes on like an unchanged one.
    var mine = function(items) {
      return items.filter(function(plan) {
        return plan.id === chosen;
      });
    };
    var repriced = reason === 'updated' && !samePlans(mine(list), mine(ui.plans.map(cellInfo)), PLAN_FIELDS);
    var quiet = reason === 'updated' && !repriced;
    var resume = plans.resume;
    plans.resume = '';
    plans.held = false;
    plans.status = ok ? 'ok' : reason;
    plans.can = ok ? can : { subscribe: false, gift: false };
    plans.lists = lists;
    // An account that is offered gifts only reads on the choice why it cannot subscribe.
    plans.blocked = ok && blocked && text(blocked.text) ? blocked : null;
    if (ok) {
      plans.purpose = purpose;
    }
    // Login fades only when what it shows changes.
    var changed = reason !== (plans.recheck || 'same');
    plans.recheck = '';
    var write = function() {
      if (list) {
        plans.account = true;
        plans.shown = purpose;
        if (reason !== 'same') {
          var pick = list.filter(function(plan) {
            return plan.selected;
          })[0] || list[0];
          writeCells(list, reason === 'updated' || (first && hasPlan(list, chosen)) ? chosen : pick.id);
        }
        setLine(ui.plansNotice, text(result.notice));
        var replaced = (list.length === 1 && tp('plans-replaced-one')) || tp('plans-replaced');
        // The line about gifts goes once they are offered again.
        var back = can.gift && ui.plansLine.textContent === t('gift-gone');
        var stays = quiet || back || ui.plansLine.hidden ? '' : ui.plansLine.textContent;
        setLine(ui.plansLine, gone ? t('gift-gone') : repriced ? t('plans-updated') : reason === 'replaced' || lost ? replaced : stays);
      }
      if (blocked) {
        renderBlocked(blocked);
      }
      if (switched) {
        saveGift();
      }
      renderAccount();
      renderChoice();
      renderPurpose();
    };
    // Login fades to what it shows next. Any other step is rewritten at once: a step change carries the motion.
    if (ok || current !== 'login' || !changed) {
      write();
    } else {
      swap(loginParts(), 'login', write);
    }
    post('plans', { reason: reason });

    if (reason === 'failed') {
      announce(t('plans-failed'));
    } else if (reason === 'blocked') {
      announce(text(blocked.text));
    }
    if (current === 'pay' && ok && !switched) {
      if (reason === 'replaced') {
        backToPlans();
      } else if (repriced || why === 'unavailable') {
        renderPay();
        if (why === 'unavailable') {
          payForm(true);
        }
        fiatText(t(repriced ? 'plans-updated' : 'pay-error'));
        measure(SWAP_IN_MS);
      }
    } else if (current === 'choice' || current === 'recipient' || current === 'plans' || current === 'pay') {
      // What was in view stands no longer: Login says why, or the choice shows what is left.
      if (!ok) {
        moveTo('login');
      } else if (switched || left) {
        plans.focusLine = gone;
        moveTo('choice');
      }
    } else if (current === 'login' && ok) {
      // The answer is there: the page goes on to where the account was heading.
      plans.focusLine = reason === 'replaced' || repriced || lost || gone;
      // A purpose the account did not choose starts from the choice, never from its Plans or Payment.
      moveTo(switched ? 'choice' : resume === 'pay' && lost ? 'plans' : resume || 'choice');
    }
  }

  // The gift's own wording where a line has one.
  function tp(key, values) {
    var own = key + '-gift';
    return t(plans.purpose === 'gift' && strings[own] ? own : key, values);
  }

  // A reload on a step past the choice waits on Login for the server's answer, then goes on to that step.
  function resumeStep() {
    return login.state === 'signed' && /^(recipient|plans|pay)$/.test(firstStep) ? firstStep : '';
  }

  /* Purpose: a subscription for the account, or a gift */

  // The step's own sentence in the markup is the subscription's; the gift has its own.
  var leads = {};

  // The choice shows what the account may buy. An account that is offered no subscription reads why.
  function renderChoice() {
    var both = plans.can.subscribe && plans.can.gift;
    ui.choose.forEach(function(button) {
      var purpose = button.getAttribute('data-purpose');
      button.hidden = !plans.can[purpose];
      // One main button on the step: the gift takes that place when it stands alone.
      button.classList.toggle('cta-button--plain', purpose === 'gift' && both);
    });
    var refusal = plans.blocked;
    var url = refusal ? text(refusal.url) : '';
    var link = /^https:\/\//i.test(url);
    // The lead offers what the buttons offer: an account given no reason still reads of the gift alone.
    var alone = plans.can.gift && !plans.can.subscribe;
    ui.choiceLead.textContent = refusal ? text(refusal.text) : (alone && t('choice-lead-gift')) || leads.choice;
    ui.choiceMore.hidden = !link;
    if (link) {
      ui.choiceLink.setAttribute('href', url);
      ui.choiceLink.textContent = text(refusal.url_text) || t('plans-more');
    } else {
      ui.choiceLink.removeAttribute('href');
    }
  }

  // What Plans and Payment say for the purpose under way, and whose cell stands under the list.
  function renderPurpose() {
    var isGift = plans.purpose === 'gift';
    var to = gift.recipient;
    ui.plansLead.textContent = (isGift && t('plans-lead-gift')) || leads.plans;
    ui.payLead.textContent = (isGift && t('pay-lead-gift')) || leads.pay;
    ui.plansSelf.hidden = isGift;
    ui.plansRecipient.hidden = !isGift;
    ui.terms.hidden = isGift;
    ui.termsGift.hidden = !isGift;
    if (to) {
      ui.recipientName.textContent = to.name;
      ui.recipientUsername.textContent = to.username ? '@' + to.username : '';
      ui.recipientUsername.parentNode.hidden = !to.username;
      setAvatar(to.name, to.picture, ui.recipientAvatar);
    }
  }

  // The cells take the purpose's list as the server last gave it.
  function setPurpose(purpose) {
    var list = plans.lists[purpose];
    if (!list) {
      return;
    }
    if (plans.purpose !== purpose) {
      // The chosen plan belonged to the other list.
      store('sessionStorage', PLAN_KEY, null);
    }
    plans.purpose = purpose;
    saveGift();
    if (plans.shown !== purpose) {
      var pick = list.filter(function(plan) {
        return plan.selected;
      })[0] || list[0];
      writeCells(list, pick.id);
      plans.shown = purpose;
      setLine(ui.plansLine, '');
    }
    renderPurpose();
  }

  // Kept for the tab's session, so a reload on Plans or Payment goes on with the same gift.
  function saveGift() {
    var on = plans.purpose === 'gift';
    store('sessionStorage', GIFT_KEY, on || gift.recipient ? JSON.stringify({ gift: on, recipient: gift.recipient }) : null);
  }

  function restoreGift() {
    var saved = null;
    try {
      saved = JSON.parse(store('sessionStorage', GIFT_KEY) || 'null');
    } catch (e) {}
    var to = saved && saved.recipient;
    if (!to || typeof to.id !== 'string' || !to.id || typeof to.name !== 'string' || !to.name) {
      return;
    }
    gift.recipient = {
      id: to.id,
      name: to.name.slice(0, 128),
      username: text(to.username).slice(0, 64),
      picture: text(to.picture) || null
    };
    ui.recipientInput.value = gift.recipient.username ? '@' + gift.recipient.username : '';
    plans.purpose = saved.gift === true ? 'gift' : 'subscribe';
  }

  // Sign-out, or a login as another account: the gift was the account's that began it.
  function clearGift() {
    gift.seq++;
    gift.recipient = null;
    plans.purpose = 'subscribe';
    store('sessionStorage', GIFT_KEY, null);
    if (ui.recipientInput) {
      ui.recipientInput.value = '';
      recipientBusy(false);
      recipientLine('');
      renderPurpose();
    }
  }

  function onChoose(e) {
    var purpose = e.currentTarget.getAttribute('data-purpose');
    if (!plans.can[purpose]) {
      return;
    }
    track('purpose_chosen', { purpose: purpose });
    if (purpose === 'gift') {
      // The gift's plans follow once its recipient is known.
      go('recipient');
    } else {
      setPurpose(purpose);
      go('plans');
    }
  }

  /* Gift recipient: the server finds the account by its username */

  // The line under the field: the hint of the markup, or a refusal in its place.
  function recipientLine(value, error) {
    var refused = !!value && !!error;
    ui.recipientStatus.textContent = value || leads.recipientHint;
    ui.recipientStatus.classList.toggle('is-error', refused);
    ui.recipientInput.setAttribute('aria-invalid', refused ? 'true' : 'false');
    if (value) {
      announce(value);
    }
  }

  // Continue waits for the server. It stays in the tab order, so the focus is not lost.
  function recipientBusy(on) {
    var busy = on ? 'true' : 'false';
    gift.busy = on;
    ui.recipientNext.setAttribute('aria-disabled', busy);
    ui.recipientNext.setAttribute('aria-busy', busy);
    ui.recipientInput.readOnly = on;
  }

  // A username as Telegram writes it: 4 to 32 letters, digits and underscores, a letter first. An @ in front
  // and the address of a t.me link are taken off.
  function readUsername(value) {
    var name = String(value).trim().replace(/^(https?:\/\/)?(t|telegram)\.me\//i, '').replace(/^@/, '');
    return /^[a-z][a-z0-9_]{3,31}$/i.test(name) ? name : '';
  }

  function onRecipient(e) {
    e.preventDefault();
    if (gift.busy || !plans.can.gift) {
      return;
    }
    var username = readUsername(ui.recipientInput.value);
    if (!username) {
      recipientLine(t('recipient-invalid'), true);
      ui.recipientInput.focus();
      return;
    }
    // The account found last time needs no second call.
    if (gift.recipient && gift.recipient.username.toLowerCase() === username.toLowerCase()) {
      recipientLine('');
      setPurpose('gift');
      go('plans');
      return;
    }
    var seq = ++gift.seq;
    recipientBusy(true);
    recipientLine('');
    api('getGiftRecipient', { username: username }, function(result) {
      if (seq !== gift.seq || login.state !== 'signed') {
        return;
      }
      recipientBusy(false);
      result = result || {};
      var to = result.ok && result.recipient && typeof result.recipient === 'object' ? result.recipient : null;
      var id = to ? text(to.id).trim() : '';
      var name = to ? text(to.name).trim().slice(0, 128) : '';
      if (!id || !name) {
        var unavailable = result.error === 'RECIPIENT_UNAVAILABLE';
        var missing = result.error === 'RECIPIENT_NOT_FOUND' || (result.ok && !result.error);
        recipientLine(t(unavailable ? 'recipient-unavailable' : (missing ? 'recipient-missing' : 'recipient-failed')), true);
        ui.recipientInput.focus();
        return;
      }
      gift.recipient = {
        id: id,
        name: name,
        username: (text(to.username).replace(/^@/, '') || username).slice(0, 64),
        picture: text(to.photo_url) || null
      };
      setPurpose('gift');
      track('gift_recipient', {});
      go('plans');
    });
  }

  // Leaving the step ends a search that is still on its way: its answer must not change the purpose later.
  function leaveRecipient() {
    gift.seq++;
    recipientBusy(false);
  }

  function enterRecipient() {
    ui.recipientDemo.hidden = !payDemo() || params.recipient === 'missing' || params.recipient === 'fail';
  }

  // Done speaks of the gift when the credited payment was one.
  function enterDone() {
    var to = store('sessionStorage', DONE_KEY) === 'gift' ? gift.recipient : null;
    ui.doneLead.textContent = (to && t('done-lead-gift', { name: to.name })) || leads.done;
    ui.doneAgain.hidden = !to;
  }

  // The next gift starts from its recipient; the one just paid for is behind.
  function onDoneAgain() {
    store('sessionStorage', DONE_KEY, null);
    gift.recipient = null;
    ui.recipientInput.value = '';
    saveGift();
    moveTo('recipient');
  }

  // The chosen plan is gone from the account's list: Payment gives way to Plans, with the line that says so.
  function backToPlans() {
    plans.focusLine = true;
    moveTo('plans');
  }

  /* Login */

  var login = {
    clientId: '',
    nonce: '',
    lang: '',
    libState: 'none',
    state: 'idle',
    token: null,
    user: null,
    demoTimer: 0,
    verifyTimer: 0,
    verified: false
  };

  function realMode() {
    return /^\d+$/.test(login.clientId);
  }

  function configureLogin(data) {
    var wasReal = realMode();
    if (data.client_id !== undefined && /^\d+$/.test(String(data.client_id))) {
      login.clientId = String(data.client_id);
    }
    if (typeof data.nonce === 'string') {
      login.nonce = data.nonce;
    }
    if (typeof data.lang === 'string') {
      login.lang = data.lang;
    }
    if (!realMode()) {
      return;
    }
    clearTimeout(login.demoTimer);
    if (ui.demo) {
      ui.demo.hidden = true;
    }
    if (login.libState === 'ready') {
      initLibrary();
    } else {
      loadLibrary();
    }
    // A client id that comes from the host after start: the saved account was skipped as a demo one then.
    if (!wasReal && current && login.state === 'idle') {
      restoreUser();
      plans.resume = resumeStep();
    }
  }

  function loadLibrary() {
    if (login.libState === 'loading' || login.libState === 'ready') {
      return;
    }
    login.libState = 'loading';
    var tag = doc.createElement('script');
    tag.src = LOGIN_LIB;
    tag.async = true;
    tag.onload = initLibrary;
    tag.onerror = function() {
      tag.parentNode.removeChild(tag);
      libraryFailed();
    };
    doc.head.appendChild(tag);
  }

  function initLibrary() {
    var lib = window.Telegram && window.Telegram.Login;
    if (!lib || typeof lib.init !== 'function') {
      libraryFailed();
      return;
    }
    var options = { client_id: Number(login.clientId) };
    if (login.lang) {
      options.lang = login.lang;
    }
    if (login.nonce) {
      options.nonce = login.nonce;
    }
    try {
      lib.init(options, onLoginResult);
      login.libState = 'ready';
    } catch (e) {
      libraryFailed();
    }
  }

  // A kept account goes on without the library: it stays signed in, with its plan and its order.
  function libraryFailed() {
    login.libState = 'failed';
    if (login.state !== 'signed') {
      setLogin('error', t('load-failed'));
    }
  }

  function onAuthClick() {
    if (login.state === 'waiting') {
      return;
    }
    if (realMode()) {
      if (login.libState !== 'ready') {
        return;
      }
      // The library's own document listener opens its popup from this same click.
      setLogin('waiting', t('waiting'));
      track('login_started', { mode: 'real' });
      return;
    }
    setLogin('waiting', t('demo-waiting'));
    track('login_started', { mode: 'demo' });
    var outcome = params.demo === 'cancel' || params.demo === 'error' ? params.demo : 'signed';
    clearTimeout(login.demoTimer);
    login.demoTimer = setTimeout(function() {
      if (outcome === 'cancel') {
        setLogin('idle', t('cancelled'));
      } else if (outcome === 'error') {
        setLogin('error', t('error'));
      } else {
        signIn(null, { name: t('sample-name') }, true);
        post('login', { demo: true });
      }
      track('login_result', { result: outcome, mode: 'demo' });
    }, DEMO_WAIT_MS);
  }

  function onLoginResult(data) {
    data = data || {};
    if (data.id_token && typeof data.id_token === 'string') {
      var claims = decodeToken(data.id_token) || data.user || {};
      signIn(data.id_token, claims, false);
      post('login', { id_token: data.id_token });
      track('login_result', { result: 'signed', mode: 'real' });
    } else if (data.error === 'popup_closed') {
      setLogin('idle', t('cancelled'));
      track('login_result', { result: 'cancel', mode: 'real' });
    } else {
      setLogin('error', t('error'));
      track('login_result', { result: 'error', mode: 'real' });
    }
  }

  // For display only: the parent's server verifies the token.
  function decodeToken(token) {
    try {
      var part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) {
        part += '=';
      }
      var bytes = atob(part);
      var text = decodeURIComponent(bytes.split('').map(function(c) {
        return '%' + ('0' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(''));
      var claims = JSON.parse(text);
      return claims && typeof claims === 'object' ? claims : null;
    } catch (e) {
      return null;
    }
  }

  function displayName(claims) {
    var name = typeof claims.name === 'string' ? claims.name : '';
    if (!name) {
      name = [claims.given_name, claims.family_name].filter(function(v) {
        return typeof v === 'string' && v;
      }).join(' ');
    }
    if (!name && typeof claims.preferred_username === 'string') {
      name = claims.preferred_username;
    }
    return name.trim().slice(0, 128);
  }

  function initials(name) {
    var parts = name.split(/\s+/).filter(Boolean);
    var out = parts.slice(0, 2).map(function(p) {
      return p.charAt(0);
    }).join('');
    return out.toUpperCase() || '?';
  }

  function setAvatar(name, picture, box) {
    box = box || ui.avatar;
    box.textContent = initials(name);
    if (typeof picture === 'string' && /^https:\/\//i.test(picture)) {
      var img = doc.createElement('img');
      img.alt = '';
      img.onload = function() {
        box.textContent = '';
        box.appendChild(img);
      };
      img.src = picture;
    }
  }

  // The account is shown on Login and again on Plans, next to the button that buys for it.
  function showUser(name, picture) {
    ui.userName.textContent = name;
    ui.choiceUser.textContent = name;
    ui.plansUser.textContent = name;
    setAvatar(name, picture);
    setAvatar(name, picture, ui.choiceAvatar);
    setAvatar(name, picture, ui.plansAvatar);
  }

  function signIn(token, claims, demo, quiet) {
    var name = displayName(claims) || t('sample-name');
    if (login.state === 'signed') {
      // Another login result while an account is signed in: the chosen plan, the kept orders and Done were that
      // account's.
      store('sessionStorage', PLAN_KEY, null);
      forgetOrders();
      store('sessionStorage', DONE_KEY, null);
      clearGift();
    }
    login.token = token;
    login.verified = false;
    login.user = { name: name, picture: claims.picture || null, demo: !!demo };
    showUser(name, claims.picture);
    ui.userNote.textContent = demo ? t('sample') : t('unverified');
    ui.userNote.hidden = false;
    resetPlans();
    setLogin('signed', '');
    saveUser();
    if (token && embedded) {
      awaitVerified();
    } else {
      refreshPlans('login');
    }
    if (!quiet) {
      announce(t('signed', { name: name }));
    }
  }

  // The server knows the account only once the host has verified the token, so the plans are asked after
  // verified. A host that never answers must not leave the account waiting for its plans for good.
  function awaitVerified() {
    plans.status = 'checking';
    renderAccount();
    clearTimeout(login.verifyTimer);
    login.verifyTimer = setTimeout(function() {
      if (login.state === 'signed' && login.token) {
        setLogin('error', t('verify-failed'));
      }
    }, VERIFY_WAIT_MS);
  }

  // Kept for the tab's session so a reload on Payment continues the order; the token is never stored.
  function saveUser() {
    var user = login.state === 'signed' ? login.user : null;
    store('sessionStorage', USER_KEY, user ? JSON.stringify({
      name: ui.userName.textContent,
      picture: user.picture,
      demo: user.demo,
      verified: ui.userNote.hidden
    }) : null);
  }

  function restoreUser() {
    var saved = null;
    try {
      saved = JSON.parse(store('sessionStorage', USER_KEY) || 'null');
    } catch (e) {}
    if (!saved || typeof saved.name !== 'string' || !saved.name || !!saved.demo === realMode()) {
      return;
    }
    signIn(null, { name: saved.name, picture: saved.picture }, !!saved.demo, true);
    if (saved.verified) {
      ui.userNote.textContent = '';
      ui.userNote.hidden = true;
      saveUser();
    }
  }

  function onVerified(data) {
    // One verdict for a token: a repeated message must not ask for the plans again.
    if (login.state !== 'signed' || !login.token || login.verified) {
      return;
    }
    clearTimeout(login.verifyTimer);
    if (data.ok) {
      login.verified = true;
      var user = data.user || {};
      var named = typeof user.name === 'string' && user.name.trim();
      if (user.photo_url) {
        login.user.picture = user.photo_url;
      }
      if (named) {
        login.user.name = user.name.trim().slice(0, 128);
      }
      if (named || user.photo_url) {
        showUser(named ? login.user.name : ui.userName.textContent, login.user.picture);
      }
      ui.userNote.textContent = '';
      ui.userNote.hidden = true;
      saveUser();
      // The server may tie the account to the session only once it has verified the token.
      refreshPlans('verified');
    } else {
      login.token = null;
      setLogin('error', t('verify-failed'));
    }
  }

  function setLogin(state, line) {
    login.state = state;
    ui.login.setAttribute('data-state', state);
    ui.auth.hidden = state === 'signed' || state === 'error';
    ui.auth.disabled = state === 'waiting';
    ui.auth.setAttribute('aria-busy', state === 'waiting' ? 'true' : 'false');
    ui.user.hidden = state !== 'signed';
    ui.retry.hidden = state !== 'error';
    ui.cancel.hidden = !(state === 'waiting' && realMode());
    ui.status.textContent = line || '';
    ui.status.hidden = !line;
    ui.status.classList.toggle('is-error', state === 'error');
    if (state !== 'signed') {
      clearTimeout(login.verifyTimer);
      login.verified = false;
      login.token = null;
      login.user = null;
      saveUser();
      // The chosen plan, the kept orders and Done belong to the account that was signed in.
      store('sessionStorage', PLAN_KEY, null);
      forgetOrders();
      store('sessionStorage', DONE_KEY, null);
      clearGift();
      resetPlans();
    }
    renderAccount();
    if (line) {
      announce(line);
    }
    measure(SWAP_IN_MS);
  }

  function onPurchase() {
    if (plans.status !== 'ok') {
      return;
    }
    var plan = selectedPlan().value;
    var message = { plan: plan };
    if (login.token) {
      message.id_token = login.token;
    }
    if (plans.purpose === 'gift' && gift.recipient) {
      message.recipient = gift.recipient.id;
    }
    post('purchase', message);
    track('purchase_pressed', { plan: plan, purpose: plans.purpose });
    go('pay');
  }

  /* Payment: the card flow of ads.telegram.org (promote.js, Account.initAddFiatPopup to eFiatCreateOrder) */

  var fiatPayment = null;

  function payDemo() {
    return !(window.Aj && typeof window.Aj.apiRequest === 'function') && !metaContent('premium-api-url');
  }

  // A call that gets no answer ends as a network error, so no step waits forever.
  var API_MS = 30000;

  function api(method, params, callback) {
    var open = true;
    var timer = setTimeout(function() {
      answer({ error: 'NETWORK_ERROR' });
    }, API_MS);
    function answer(result) {
      if (open) {
        open = false;
        clearTimeout(timer);
        callback(result);
      }
    }
    apiSend(method, params, answer);
  }

  function apiSend(method, params, callback) {
    if (window.Aj && typeof window.Aj.apiRequest === 'function') {
      // An answer never runs inside the call, so the page's start-up order holds with any host.
      window.Aj.apiRequest(method, params, function(result) {
        setTimeout(function() {
          callback(result);
        }, 0);
      });
      return;
    }
    var url = metaContent('premium-api-url');
    if (url) {
      // The call carries the visitor's cookies: only an https address or one on this site.
      if (!/^https:\/\//i.test(url) && /^([a-z][a-z0-9+.\-]*:|\/\/)/i.test(url)) {
        setTimeout(function() {
          callback({ error: 'API_URL_INVALID' });
        }, 0);
        return;
      }
      fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: method, params: params })
      }).then(function(response) {
        return response.json();
      }).then(callback, function() {
        callback({ error: 'NETWORK_ERROR' });
      });
      return;
    }
    demoApi(method, params, callback);
  }

  var demoGone = '';

  // The demo's gifts: the durations Telegram sells a gift for.
  var DEMO_GIFTS = [
    { id: 'gift_12', name: '1 Year', summary: '$28.99 total', price: '$28.99', per_month: '$2.42', discount: '\u221239%', selected: true, best: true },
    { id: 'gift_6', name: '6 Months', summary: '$15.99 total', price: '$15.99', per_month: '$2.67', discount: '\u221233%' },
    { id: 'gift_3', name: '3 Months', summary: '$11.99 total', price: '$11.99', per_month: '$4.00', discount: '' }
  ];

  // Sample accounts for plans= in the page's address; same returns the template's own list. gift=off leaves
  // the gifts out, as a server that sells none does.
  function demoPlans() {
    var kind = params.plans;
    if (kind === 'fail') {
      return { error: 'NETWORK_ERROR' };
    }
    var answer = { ok: true };
    if (params.gift !== 'off') {
      answer.gift_plans = DEMO_GIFTS.filter(function(plan) {
        return plan.id !== demoGone;
      });
    }
    if (kind === 'blocked') {
      answer.plans = [];
      answer.blocked = { text: 'This account already has Telegram Premium.', url: 'https://telegram.org/faq_premium', url_text: 'About Premium' };
      return answer;
    }
    var prices = {
      '24': ['$35.99 for 2 years', '$35.99', '$1.50', '\u221250%'],
      '12': ['$23.99 a year', '$23.99', '$2.00', '\u221233%'],
      '1': ['$2.99 a month', '$2.99', '$2.99', '']
    };
    var keep = kind === 'two' ? ['12', '1'] : kind === 'one' ? ['1'] : null;
    var offered = plans.sample.filter(function(plan) {
      return (!keep || keep.indexOf(plan.id) >= 0) && plan.id !== demoGone;
    });
    answer.plans = offered.map(function(plan) {
      var copy = {};
      PLAN_FIELDS.forEach(function(key) {
        copy[key] = plan[key];
      });
      if (kind === 'prices' && prices[plan.id]) {
        ['summary', 'price', 'per_month', 'discount'].forEach(function(key, i) {
          copy[key] = prices[plan.id][i];
        });
      }
      copy.selected = !!keep && plan.id === keep[0];
      // The best offer is marked where there is a choice of three.
      copy.best = plan.best && offered.length > 2;
      return copy;
    });
    if (kind === 'prices') {
      answer.notice = 'Prices include local taxes.';
    }
    return answer;
  }

  // The demo's account has no name of its own: one is made of the username, maria_keller to Maria Keller.
  function demoName(username) {
    return username.split('_').filter(Boolean).map(function(part) {
      return part.charAt(0).toUpperCase() + part.slice(1);
    }).join(' ') || username;
  }

  // Stands in for a server when none is set: the same answers, kept across reloads.
  // pay=unavailable turns the first order away with PLAN_UNAVAILABLE and drops that plan from the list.
  function demoApi(method, fields, callback) {
    var later = function(result) {
      setTimeout(function() {
        callback(result);
      }, DEMO_API_MS);
    };
    if (method === 'getPlans') {
      later(demoPlans());
      return;
    }
    // Any username is found, under a name made of it. recipient=missing and recipient=fail show the two refusals.
    if (method === 'getGiftRecipient') {
      later(params.recipient === 'fail' ? { error: 'NETWORK_ERROR' } : params.recipient === 'missing' ? { error: 'RECIPIENT_NOT_FOUND' } : {
        ok: true,
        recipient: { id: 'demo_' + String(fields.username).toLowerCase(), name: demoName(String(fields.username)), username: String(fields.username) }
      });
      return;
    }
    if (method === 'createPaymentOrder' && params.pay === 'unavailable' && !demoGone) {
      demoGone = String(fields.plan);
      later({ error: 'PLAN_UNAVAILABLE' });
      return;
    }
    var orders = {};
    try {
      orders = JSON.parse(localStorage.getItem(DEMO_ORDERS_KEY) || '{}') || {};
    } catch (e) {}
    var outcome = params.pay === '3ds' || params.pay === 'fail' ? params.pay : 'ok';
    var order = fields.order_id ? orders[fields.order_id] : null;
    var error = '';
    if (method === 'createPaymentOrder') {
      orders = {};
      order = { order_id: 'demo_' + String(fields.nonce).slice(0, 16), attempt: 1, status: 'created', plan: fields.plan };
      order.attempt_id = order.order_id + '_1';
    } else if (!order) {
      error = 'ORDER_NOT_FOUND';
    } else if (method === 'createPaymentAttempt') {
      if (/^(failed|expired|settlement_conflict)$/.test(order.status)) {
        order.attempt++;
        order.attempt_id = order.order_id + '_' + order.attempt;
        order.status = 'created';
      }
    } else if (fields.attempt_id !== order.attempt_id) {
      error = 'ATTEMPT_NOT_FOUND';
    } else if (method === 'getPaymentForm') {
      if (order.status === 'created') {
        order.status = 'form_ready';
      }
    } else if (method === 'submitPaymentCredentials') {
      if (order.status === 'form_ready' && fields.credentials && fields.credentials.type === 'card') {
        order.status = 'processing';
      } else {
        error = 'FORM_EXPIRED';
      }
    } else if (method === 'getPaymentStatus') {
      if (order.status === 'processing') {
        order.status = outcome === 'fail' ? 'failed' : outcome === '3ds' ? 'verification_required' : 'credited';
      } else if (order.status === 'verification_required' && store('localStorage', DEMO_BANK_KEY) === order.order_id) {
        order.status = 'credited';
      }
    } else {
      error = 'METHOD_INVALID';
    }
    var result = { error: error };
    if (!error) {
      orders[order.order_id] = order;
      store('localStorage', DEMO_ORDERS_KEY, JSON.stringify(orders));
      result = { ok: true, order_id: order.order_id, attempt_id: order.attempt_id, status: order.status };
      if (order.status === 'form_ready') {
        result.hosted_methods = [{ key: 'default', title: 'Credit card', checkout_url: demoUrl('demo/checkout.html') }];
      } else if (order.status === 'verification_required') {
        result.verification_url = demoUrl('demo/verify.html?order=' + encodeURIComponent(order.order_id));
      }
    }
    later(result);
  }

  function demoUrl(path) {
    return new URL(path, location.href).href;
  }

  function planRadio(value) {
    for (var i = 0; i < ui.plans.length; i++) {
      if (ui.plans[i].value === value) {
        return ui.plans[i];
      }
    }
    return null;
  }

  function pickPlan(value) {
    var radio = planRadio(value);
    if (radio && !radio.checked) {
      radio.checked = true;
      store('sessionStorage', PLAN_KEY, value);
    }
  }

  function renderPay() {
    var radio = planRadio(fiatPayment.plan) || selectedPlan();
    ui.payPlan.textContent = radio.getAttribute('data-plan-name');
    ui.payPrice.textContent = radio.getAttribute('data-summary');
    var user = login.user || {};
    // A gift is paid for its recipient: the summary names that account.
    var to = plans.purpose === 'gift' ? gift.recipient : null;
    ui.payUser.textContent = to ? to.name : ui.userName.textContent || user.name || '';
    ui.payUsername.textContent = to && to.username ? '@' + to.username : '';
    ui.payUserNote.hidden = !(to && to.username);
    setAvatar(ui.payUser.textContent, to ? to.picture : user.picture, ui.payAvatar);
  }

  // The plan replaces the source's amount form: it can change only while no order exists.
  function payForm(on) {
    ui.payCreate.hidden = !on;
    ui.payChange.hidden = !on;
  }

  // An order under way is kept apart for each thing to pay for: the subscription's under PAY_KEY, a gift's under
  // PAY_KEY and the recipient's id. The step finds only the order for what it shows. An order for anything else
  // stays where it is and is resumed when the person comes back to it.
  function orderKey() {
    if (plans.purpose !== 'gift') {
      return PAY_KEY;
    }
    return gift.recipient && gift.recipient.id ? PAY_KEY + ':' + gift.recipient.id : '';
  }

  // Every order this browser keeps: they belong to the account that was signed in.
  function forgetOrders() {
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var key = localStorage.key(i);
        if (key === PAY_KEY || key.indexOf(PAY_KEY + ':') === 0) {
          localStorage.removeItem(key);
        }
      }
    } catch (e) {}
  }

  // A kept record is resumed when it is an order for the step's own recipient, or for none, and its plan is in
  // the list. Its plan comes first.
  function keptFits(saved, payment) {
    return !!(saved.orderId && saved.attemptId && (saved.recipient || '') === payment.recipient &&
      planRadio(saved.plan));
  }

  function enterPay() {
    var payment = fiatPayment = {
      busy: false,
      stopped: false,
      requestGeneration: 0,
      refused: {},
      timer: false,
      methods: [],
      frame: false,
      frameOrigin: '',
      frameClosed: false,
      messageListener: false,
      orderId: '',
      attemptId: '',
      restoredAttemptId: '',
      verificationFinished: false,
      status: '',
      plan: selectedPlan().value,
      recipient: plans.purpose === 'gift' && gift.recipient ? gift.recipient.id : '',
      key: orderKey()
    };
    ui.payDemo.hidden = !payDemo();
    ui.payFlow.hidden = true;
    ui.payRecovery.hidden = true;
    ui.payConfirm.hidden = true;
    ui.payMethods.textContent = '';
    ui.payFrame.textContent = '';
    fiatText('');
    ui.payFrame.classList.remove('is-held');
    payForm(true);
    payment.messageListener = function(event) {
      fiatHostedMessage(event);
    };
    window.addEventListener('message', payment.messageListener);
    try {
      var saved = payment.key ? JSON.parse(localStorage.getItem(payment.key) || 'false') : false;
      // A record that is not an order for this choice, or whose plan is not in the list, is dropped.
      if (saved && keptFits(saved, payment)) {
        payment.orderId = saved.orderId;
        payment.attemptId = saved.attemptId;
        payment.restoredAttemptId = saved.attemptId;
        payment.verificationFinished = !!saved.verificationFinished;
        payment.plan = saved.plan;
        pickPlan(saved.plan);
        payForm(false);
        ui.payFlow.hidden = false;
        fiatText(t('pay-preparing'), true);
        fiatStatus();
      } else if (saved) {
        localStorage.removeItem(payment.key);
      }
    } catch (e) {}
    renderPay();
  }

  function leavePay() {
    var payment = fiatPayment;
    if (!payment) {
      return;
    }
    payment.stopped = true;
    clearTimeout(payment.timer);
    window.removeEventListener('message', payment.messageListener);
    if (payment.frame) {
      dropFrame(payment.frame);
    }
  }

  // The frame goes once the leaving body has faded out, so it never vanishes from a visible step.
  function dropFrame(frame) {
    var step = ui.stepByName.pay;
    var anim = step.classList.contains('is-leaving') ? step.pwStep : null;
    var remove = function() {
      if (frame.parentNode) {
        frame.parentNode.removeChild(frame);
      }
    };
    if (anim) {
      anim.finished.then(remove, remove);
    } else {
      remove();
    }
  }

  function fiatNonce() {
    var bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.prototype.map.call(bytes, function(byte) {
      return ('0' + byte.toString(16)).slice(-2);
    }).join('');
  }

  function fiatText(text, animated) {
    if (ui.payStatus.textContent !== text) {
      ui.payStatus.textContent = text;
    }
    // The confirming line has its ring in the waiting card; every other line closes the card. While a frame
    // still holds the card's place, as a bank's page does when the server settles first, the ring stands under
    // the line.
    var confirming = text === t('pay-confirming');
    var card = confirming && !fiatPayment.frame;
    ui.payLine.classList.toggle('is-waiting', !!animated || (confirming && !card));
    ui.payLine.hidden = !text;
    // Any line opens the block: a refused first call has not opened it yet.
    if (text) {
      ui.payFlow.hidden = false;
    }
    fiatWait(card);
  }

  // The card in the form's place while a sent payment is confirmed. Every poll repeats the status: a card in
  // view stays as it is.
  function fiatWait(on) {
    if (ui.payWait.hidden === !on) {
      return;
    }
    // The room is the card's while it shows and the slot's once it has gone.
    ui.payFrame.classList.toggle('is-held', !on);
    if (!on) {
      fade(ui.payWait, false, 0);
      // A card that comes back later has no form before it.
      fiatPayment.frameClosed = false;
      return;
    }
    // After a form the card stands on the form's ground at once and only its content fades in. With no form
    // before it the page was reloaded: the whole card fades in and comes into view, as the form does.
    var fresh = !fiatPayment.frameClosed;
    fade(ui.payWait, true, fresh ? SWAP_IN_MS : 0);
    if (fresh) {
      reveal(ui.payFlow);
    }
    // The line above is spoken as it changes; the card's note follows it.
    announce(ui.payWait.textContent.trim());
  }

  function fiatApi(method, params, onSuccess) {
    var payment = fiatPayment;
    if (!payment || payment.stopped || payment.busy) {
      return;
    }
    var requestGeneration = payment.requestGeneration;
    payment.busy = true;
    api(method, params, function(result) {
      if (payment.stopped || payment.requestGeneration !== requestGeneration) {
        return;
      }
      payment.busy = false;
      result = result || { error: 'EMPTY_ANSWER' };
      // The plan is gone for this account: the order ends here, and the account's plans are asked again.
      if (result.error === 'PLAN_UNAVAILABLE') {
        fiatFlushHostedCredentials();
        fiatOpenMethod('new_order');
        // Nothing to press until the account's plans are known again.
        payForm(false);
        fiatText(t('plans-loading'), true);
        measure(SWAP_IN_MS);
        refreshPlans('unavailable');
        return;
      }
      if ((result.error === 'RECIPIENT_NOT_FOUND' || result.error === 'RECIPIENT_UNAVAILABLE') && payment.recipient) {
        fiatOpenMethod('new_order');
        clearGift();
        setPurpose('gift');
        recipientLine(t(result.error === 'RECIPIENT_NOT_FOUND' ? 'recipient-missing' : 'recipient-unavailable'), true);
        go('recipient');
        return;
      }
      if (result.error === 'PAYMENT_ATTEMPTS_EXHAUSTED') {
        fiatOpenMethod('new_order');
        return;
      }
      // An order restored on entering the step that the server does not know: start over from the plan.
      if ((result.error === 'ORDER_NOT_FOUND' || result.error === 'ATTEMPT_NOT_FOUND') && payment.restoredAttemptId) {
        fiatOpenMethod('new_order');
        return;
      }
      if (result.error && !result.ok) {
        if (method === 'submitPaymentCredentials' && result.error === 'NETWORK_ERROR') {
          // No answer to a card that was sent: the server may have taken it, so the page asks for the order.
          payment.status = '';
          fiatCloseFrame();
          fiatText(t('pay-confirming'));
          fiatPoll();
        } else if (payment.orderId && payment.status !== 'form_ready' && !ui.payMethods.firstChild) {
          // The page was waiting on the server, with nothing to press: it asks again. A call with no answer
          // leaves the waiting line in view. So does one error from the server; the error is shown when a
          // call is refused again before it has worked.
          if (result.error !== 'NETWORK_ERROR') {
            if (payment.refused[method]) {
              fiatText(t('pay-error'));
            }
            payment.refused[method] = true;
          }
          fiatPoll();
        } else {
          fiatText(t('pay-error'));
          if (!payment.orderId) {
            // No order to go on with: it can be started again.
            payForm(true);
          } else if (method === 'submitPaymentCredentials') {
            // The form has handed over what it had: it closes, and the methods come back.
            fiatCloseFrame();
            fiatMethods(payment.methods);
          }
        }
        measure(SWAP_IN_MS);
        fiatFlushHostedCredentials();
        return;
      }
      payment.refused[method] = false;
      onSuccess(result);
      fiatFlushHostedCredentials();
    });
  }

  function fiatSave() {
    var payment = fiatPayment;
    if (!payment.key) {
      return;
    }
    try {
      localStorage.setItem(payment.key, JSON.stringify({
        orderId: payment.orderId,
        attemptId: payment.attemptId,
        verificationFinished: payment.verificationFinished,
        plan: payment.plan,
        recipient: payment.recipient
      }));
    } catch (e) {}
  }

  function fiatResult(status) {
    var payment = fiatPayment;
    if (payment.tracked !== status) {
      payment.tracked = status;
      track('payment_result', { result: status, plan: payment.plan });
    }
  }

  function fiatUpdate(result, fromForm) {
    var payment = fiatPayment;
    // The answer ends a poll that was waiting; the statuses that need one arm the next below.
    clearTimeout(payment.timer);
    payment.orderId = result.order_id || payment.orderId;
    payment.attemptId = result.attempt_id || payment.attemptId;
    var offered = result.hosted_methods || [];
    // An answer that leaves no order to go on with, or nothing to choose from, is broken:
    // the order is dropped and can be started again.
    if (!payment.orderId || (result.status === 'form_ready' && !offered.length)) {
      fiatOpenMethod('new_order');
      fiatText(t('pay-error'));
      return;
    }
    payment.status = result.status;
    if (result.status !== 'verification_required') {
      payment.verificationFinished = false;
    }
    fiatSave();
    payForm(false);
    if (result.status !== 'form_ready') {
      ui.payMethods.textContent = '';
    }
    if (result.status === 'form_ready') {
      fiatText(t('pay-choose'));
      fiatMethods(offered);
    } else if (result.status === 'created') {
      // A form the server has refused is asked for again: the line in view stays.
      if (!payment.refused.getPaymentForm) {
        fiatText(t('pay-preparing'), true);
      }
      // The form call's own answer that the form is not made yet: the page asks again a poll later.
      if (fromForm) {
        fiatPoll();
      } else {
        fiatForm();
      }
    } else if (result.status === 'form_pending') {
      fiatText(t('pay-preparing'), true);
      fiatPoll();
    } else if (result.status === 'verification_required') {
      fiatText(tp('pay-verify'));
      if (!payment.verificationFinished) {
        fiatOpenFrame(result.verification_url);
      }
      fiatPoll();
    } else if (result.status === 'failed' || result.status === 'expired' || result.status === 'settlement_conflict') {
      fiatText(tp('pay-failed'));
      fiatRetry();
      fiatResult(result.status);
    } else if (result.status === 'credited') {
      fiatCloseFrame();
      fiatResult(result.status);
      try {
        localStorage.removeItem(payment.key);
      } catch (e) {}
      store('sessionStorage', DONE_KEY, payment.recipient ? 'gift' : '1');
      moveTo('done');
      // The step changes first; the confetti comes once the page has its new height.
      setTimeout(confetti, STEP_MS);
    } else {
      fiatText(t('pay-confirming'));
      fiatPoll();
    }
    var showRecovery = payment.restoredAttemptId &&
      payment.restoredAttemptId === payment.attemptId &&
      result.status === 'verification_required' &&
      !payment.verificationFinished;
    if (!showRecovery) {
      ui.payConfirm.hidden = true;
    }
    ui.payRecovery.hidden = !showRecovery || !ui.payConfirm.hidden;
    if (result.error) {
      fiatText(t('pay-error'));
    }
  }

  function fiatButton(key, title) {
    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'cta-button js-pay-method';
    button.setAttribute('data-method', key);
    button.textContent = title;
    return button;
  }

  function fiatMethods(methods) {
    var payment = fiatPayment;
    payment.methods = methods;
    var box = ui.payMethods;
    var fresh = !box.firstChild;
    box.textContent = '';
    box.hidden = fresh;
    methods.forEach(function(method) {
      box.appendChild(fiatButton(method.key, method.title));
    });
    fade(box, true, fresh ? SWAP_IN_MS : 0);
  }

  function fiatRetry() {
    fiatCloseFrame();
    ui.payMethods.textContent = '';
    ui.payMethods.appendChild(fiatButton('retry', t('pay-retry')));
  }

  // The source's showConfirm popup, as a dialog in place of the recovery line.
  function showConfirm() {
    ui.payRecovery.hidden = true;
    ui.payConfirm.hidden = false;
    ui.payConfirm.querySelector('.pw-confirm-text').focus();
  }

  function closeConfirm(start) {
    ui.payConfirm.hidden = true;
    if (start) {
      fiatOpenMethod('new_order');
      ui.payCreate.focus();
    } else {
      ui.payRecovery.hidden = false;
      ui.payRecovery.querySelector('a').focus();
    }
  }

  function fiatOpenMethod(key) {
    var payment = fiatPayment;
    if (key === 'new_payment') {
      showConfirm();
      return;
    }
    if (key === 'new_order') {
      payment.requestGeneration++;
      payment.busy = false;
      clearTimeout(payment.timer);
      payment.timer = false;
      payment.orderId = '';
      payment.attemptId = '';
      payment.restoredAttemptId = '';
      payment.verificationFinished = false;
      payment.status = '';
      payment.methods = [];
      fiatCloseFrame();
      fiatText('');
      ui.payFrame.classList.remove('is-held');
      ui.payMethods.textContent = '';
      ui.payRecovery.hidden = true;
      ui.payConfirm.hidden = true;
      ui.payFlow.hidden = true;
      payForm(true);
      try {
        localStorage.removeItem(payment.key);
      } catch (e) {}
      return;
    }
    if (payment.busy) {
      return;
    }
    if (key === 'retry') {
      fiatApi('createPaymentAttempt', {
        order_id: payment.orderId,
        nonce: fiatNonce()
      }, fiatOrdered);
      return;
    }
    var method = false;
    payment.methods.forEach(function(candidate) {
      if (candidate.key === key) {
        method = candidate;
      }
    });
    if (method && fiatOpenFrame(method.checkout_url)) {
      ui.payMethods.textContent = '';
      fiatText(t('pay-checkout'));
      track('payment_method', { method: key });
    }
  }

  function fiatOpenFrame(url) {
    var payment = fiatPayment;
    var parsed;
    try {
      parsed = new URL(url);
      // Only the demo answerer's own placeholder may be served without https.
      if (parsed.protocol !== 'https:' && !(payDemo() && parsed.origin === location.origin)) {
        return false;
      }
    } catch (e) {
      return false;
    }
    if (payment.frame && payment.frame.getAttribute('src') === url) {
      return true;
    }
    fiatCloseFrame();
    payment.frameOrigin = parsed.origin;
    var frame = payment.frame = doc.createElement('iframe');
    frame.className = 'js-pay-hosted-frame';
    frame.setAttribute('title', t('pay-frame'));
    frame.setAttribute('allow', 'payment');
    frame.setAttribute('sandbox', 'allow-forms allow-scripts allow-modals allow-same-origin');
    frame.setAttribute('src', url);
    ui.payFrame.textContent = '';
    fiatWait(false);
    frame.hidden = true;
    ui.payFrame.appendChild(frame);
    fade(frame, true, SWAP_IN_MS);
    // The form opens under the fold on a phone: it comes into view by itself and takes the focus once loaded.
    reveal(ui.payFlow);
    frame.addEventListener('load', function() {
      if (payment.frame === frame && !payment.stopped) {
        try {
          frame.focus({ preventScroll: true });
        } catch (e) {
          frame.focus();
        }
      }
    }, { once: true });
    return true;
  }

  function fiatCloseFrame() {
    var payment = fiatPayment;
    if (payment.frame && payment.frame.parentNode) {
      payment.frame.parentNode.removeChild(payment.frame);
    }
    payment.frameClosed = !!payment.frame;
    // The slot keeps the form's room, so what stands above it keeps its place on the screen: a declined card,
    // an error and a retry change the line and the buttons and move nothing.
    if (payment.frame) {
      ui.payFrame.classList.add('is-held');
    }
    payment.frame = false;
    payment.frameOrigin = '';
    payment.pendingCredentials = false;
    ui.payFrame.textContent = '';
  }

  function fiatHostedMessage(event) {
    var payment = fiatPayment;
    if (!payment || !payment.frame || event.source !== payment.frame.contentWindow || event.origin !== payment.frameOrigin) {
      return;
    }
    var raw = event.data;
    if (typeof raw === 'string') {
      if (raw.length > PAY_MESSAGE_MAX) {
        return;
      }
      try {
        raw = JSON.parse(raw);
      } catch (e) {
        return;
      }
    }
    if (!raw || !raw.eventData) {
      return;
    }
    try {
      if (JSON.stringify(raw).length > PAY_MESSAGE_MAX) {
        return;
      }
    } catch (e) {
      return;
    }
    if (raw.eventType === 'web_app_open_tg_link') {
      if (payment.status !== 'verification_required' || typeof raw.eventData.path_full !== 'string' || raw.eventData.path_full.charAt(0) !== '/') {
        return;
      }
      payment.verificationFinished = true;
      fiatSave();
      ui.payRecovery.hidden = true;
      ui.payConfirm.hidden = true;
      fiatCloseFrame();
      fiatText(t('pay-confirming'));
      fiatStatus();
      return;
    }
    if (raw.eventType !== 'payment_form_submit' || !raw.eventData.credentials) {
      return;
    }
    var credentials = raw.eventData.credentials;
    if (credentials.type !== 'card' || typeof credentials.token !== 'string' || credentials.token.length < 4 || credentials.token.length > 512) {
      return;
    }
    payment.pendingCredentials = {
      order_id: payment.orderId,
      attempt_id: payment.attemptId,
      credentials: {
        type: 'card',
        token: credentials.token
      }
    };
    fiatFlushHostedCredentials();
  }

  function fiatFlushHostedCredentials() {
    var payment = fiatPayment;
    if (!payment || !payment.pendingCredentials || payment.busy) {
      return;
    }
    var pending = payment.pendingCredentials;
    payment.pendingCredentials = false;
    fiatApi('submitPaymentCredentials', pending, function(result) {
      fiatCloseFrame();
      fiatUpdate(result);
    });
  }

  function fiatForm() {
    var payment = fiatPayment;
    // A broken answer has dropped the order: there is nothing to ask for.
    if (!payment.orderId) {
      return;
    }
    fiatApi('getPaymentForm', {
      order_id: payment.orderId,
      attempt_id: payment.attemptId
    }, function(result) {
      fiatUpdate(result, true);
    });
  }

  // The answer to a new order or a new attempt: the page asks for the form unless the answer carries it.
  function fiatOrdered(result) {
    fiatPayment.refused = {};
    fiatUpdate(result);
    if (fiatPayment.status !== 'form_ready') {
      fiatForm();
    }
  }

  function fiatStatus() {
    var payment = fiatPayment;
    fiatApi('getPaymentStatus', {
      order_id: payment.orderId,
      attempt_id: payment.attemptId
    }, fiatUpdate);
  }

  function fiatPoll() {
    var payment = fiatPayment;
    clearTimeout(payment.timer);
    if (payment.stopped) {
      return;
    }
    payment.timer = setTimeout(fiatStatus, PAY_POLL_MS);
  }

  function eFiatCreateOrder(e) {
    if (e) {
      e.preventDefault();
    }
    var payment = fiatPayment;
    if (plans.status !== 'ok' || payment.busy || payment.stopped) {
      return false;
    }
    payment.plan = selectedPlan().value;
    if (!planRadio(payment.plan)) {
      moveTo('plans');
      return false;
    }
    track('payment_started', { plan: payment.plan });
    // A new order never inherits the ids of the one before.
    payment.orderId = '';
    payment.attemptId = '';
    // The press answers at once; the server's answer may take a moment.
    payForm(false);
    fiatText(t('pay-preparing'), true);
    measure(SWAP_IN_MS);
    var order = { plan: payment.plan, nonce: fiatNonce() };
    // A gift's order names who receives it; the plan is then one of the gift's.
    if (payment.recipient) {
      order.recipient = payment.recipient;
    }
    fiatApi('createPaymentOrder', order, fiatOrdered);
    return false;
  }

  /* Star and particle field */

  var visible = true;

  function setVisible(on) {
    if (on === visible) {
      return;
    }
    visible = on;
    if (window.Premium3D) {
      if (on) {
        window.Premium3D.mount(doc);
      } else {
        window.Premium3D.destroy();
      }
    }
    if (ui.field) {
      ui.field.update();
    }
  }

  function startStar() {
    if (window.Premium3D && typeof window.Premium3D.mount === 'function') {
      try {
        window.Premium3D.mount(doc);
      } catch (e) {}
    }
  }

  // Ported from the kit's fx particle field: four-point glints drifting out from the star.
  var FIELD_COLOR = '#aa69ea';
  var FIELD_SIZES = [4, 12, 10];
  var FIELD_STRIDE = 8;
  var FIELD_REACH = 1.2;
  var FIELD_FAR = 1.45;
  var FIELD_GATHER = 1.7;
  var FIELD_DRIFT = 4 / 660;
  var FIELD_COUNT = 50;
  var GLINT_POWER = 0.3;
  var GLINT_POINT_POWER = 0.55;
  var GLINT_STEPS = 14;

  function clamp(v, lo, hi) {
    return Math.min(Math.max(v, lo), hi);
  }

  function glint(size, dpr) {
    var n = Math.max(2, Math.round(size * dpr));
    var canvas = doc.createElement('canvas');
    canvas.width = canvas.height = n;
    var g = canvas.getContext('2d');
    if (!g) {
      return canvas;
    }
    var r = n / 2;
    var power = 2 / (size < 6 ? GLINT_POINT_POWER : GLINT_POWER);
    g.translate(r, r);
    g.beginPath();
    for (var q = 0; q < 4; q++) {
      for (var k = 0; k < GLINT_STEPS; k++) {
        var a = (k / GLINT_STEPS) * Math.PI / 2;
        var x = r * Math.pow(Math.cos(a), power);
        var y = r * Math.pow(Math.sin(a), power);
        var px = q === 0 ? x : q === 1 ? -y : q === 2 ? -x : y;
        var py = q === 0 ? y : q === 1 ? x : q === 2 ? -y : -x;
        g[q || k ? 'lineTo' : 'moveTo'](px, py);
      }
    }
    g.closePath();
    g.fillStyle = FIELD_COLOR;
    g.fill();
    return canvas;
  }

  function createField(head, mark) {
    var canvas = doc.createElement('canvas');
    canvas.className = 'pw-field';
    canvas.setAttribute('aria-hidden', 'true');
    head.insertBefore(canvas, head.firstChild);
    var ctx = canvas.getContext('2d');
    var n = FIELD_COUNT;
    var p = new Float32Array(n * FIELD_STRIDE);
    var images = [];
    var w = 0, h = 0, cx = 0, cy = 0, size = 0, dpr = 0;
    var introAge = 0;
    var boost = 1;
    var raf = 0;
    var last = 0;
    var seen = true;

    function inside(x, y) {
      return cx + x > -15 && cx + x < w + 15 && cy + y > -15 && cy + y < h + 15;
    }
    function apart(o, x, y) {
      for (var j = 0; j < n * FIELD_STRIDE; j += FIELD_STRIDE) {
        if (j !== o && Math.abs(p[j] - x) < 12 && Math.abs(p[j + 1] - y) < 12) {
          return false;
        }
      }
      return true;
    }
    function spawn(o) {
      var x = 0, y = 0;
      for (var tries = 0; tries < 6; tries++) {
        var a = Math.random() * Math.PI * 2;
        var c = Math.cos(a);
        var s = Math.sin(a);
        var near = (0.55 * size) / Math.sqrt(c * c + 0.36 * s * s);
        var r = near + Math.pow(Math.random(), FIELD_GATHER) * Math.max(0, Math.min(w / 2, FIELD_REACH * size) - near);
        x = r * c;
        y = 0.6 * r * s;
        if (inside(x, y) && apart(o, x, y)) {
          break;
        }
      }
      var len = Math.sqrt(x * x + y * y) || 1;
      p[o] = x;
      p[o + 1] = y;
      p[o + 2] = x / len;
      p[o + 3] = y / len;
      p[o + 4] = 0;
      p[o + 5] = 2000 + Math.floor(Math.random() * 3000);
      p[o + 6] = (50 + Math.floor(Math.random() * 50)) / 100;
      p[o + 7] = Math.floor(Math.random() * FIELD_SIZES.length);
    }
    function respawn() {
      for (var i = 0; i < n; i++) {
        spawn(i * FIELD_STRIDE);
      }
    }
    // The star publishes its spin; a tap throws the glints outward and they ease back to the drift.
    function step(dt, spin) {
      introAge += dt;
      boost = Math.max(Math.min(3.5, 1 + Math.abs(spin || 0) * 0.02), 1 + (boost - 1) * Math.exp(-dt / 200));
      var intro = introAge < 1200 ? 4 - 3 * (1 - Math.pow(1 - introAge / 1200, 3)) : 1;
      var move = FIELD_DRIFT * dt * Math.max(intro, boost);
      for (var o = 0; o < n * FIELD_STRIDE; o += FIELD_STRIDE) {
        p[o + 4] += dt;
        if (p[o + 4] > p[o + 5]) {
          spawn(o);
        } else {
          p[o] += p[o + 2] * move;
          p[o + 1] += p[o + 3] * move;
          if (!inside(p[o], p[o + 1])) {
            spawn(o);
          }
        }
      }
    }
    function paint() {
      if (!ctx) {
        return;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      var far = FIELD_FAR * size;
      for (var o = 0; o < n * FIELD_STRIDE; o += FIELD_STRIDE) {
        var x = cx + p[o];
        var y = cy + p[o + 1];
        var age = p[o + 4];
        var rest = p[o + 5] - age;
        var out = rest < 200 ? clamp(1 - rest / 150, 0, 1) : 0;
        var d = Math.sqrt(p[o] * p[o] + (p[o + 1] / 0.6) * (p[o + 1] / 0.6));
        var edge = (0.55 * size * d) / (Math.sqrt(p[o] * p[o] + p[o + 1] * p[o + 1]) || 1);
        var fade = clamp((far - d) / ((far - edge) * 0.34), 0, 1);
        var alpha = p[o + 6] * (1 - out) * fade * Math.min(1, (y - 12) / 12, (h - y) / 12, x / 24, (w - x) / 24);
        var image = images[p[o + 7]];
        if (!image) {
          continue;
        }
        var k = clamp(age / 200, 0, 1);
        var px = Math.round(image.width * ((k - 1) * (k - 1) * (3 * k - 1) + 1));
        if (alpha <= 0 || px <= 0) {
          continue;
        }
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.drawImage(image, Math.round(x * dpr - px / 2), Math.round(y * dpr - px / 2), px, px);
      }
    }
    function still() {
      introAge = Infinity;
      boost = 1;
      respawn();
      for (var s = 0; s < 2000; s += 1000 / 60) {
        step(1000 / 60, 0);
      }
      paint();
    }
    function layout() {
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      var width = head.clientWidth;
      var height = canvas.clientHeight;
      var mark2 = mark.offsetWidth;
      var fresh = width !== w || mark2 !== size || ratio !== dpr;
      if (ratio !== dpr) {
        images = FIELD_SIZES.map(function(s) {
          return glint(s, ratio);
        });
      }
      w = width;
      h = height;
      size = mark2;
      dpr = ratio;
      cx = w / 2;
      cy = mark.offsetTop + mark.offsetHeight / 2;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (fresh) {
        respawn();
      }
      if (!raf) {
        if (reducedMotion()) {
          still();
        } else {
          paint();
        }
      }
    }
    function loop(now) {
      raf = requestAnimationFrame(loop);
      var dt = clamp(now - last, 0, 50);
      last = now;
      step(dt, parseFloat(mark.getAttribute('data-spin')) || 0);
      paint();
    }
    function update() {
      var run = !!ctx && w > 0 && seen && visible && doc.visibilityState !== 'hidden' && !reducedMotion();
      if (run && !raf) {
        last = performance.now();
        raf = requestAnimationFrame(loop);
      } else if (!run && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        if (reducedMotion()) {
          still();
        }
      }
    }
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver(function(entries) {
        seen = entries[entries.length - 1].isIntersecting;
        update();
      }).observe(canvas);
    }
    doc.addEventListener('visibilitychange', update);
    listen(motionQuery, update);
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function() {
        layout();
      }).observe(head);
    } else {
      window.addEventListener('resize', layout);
    }
    layout();
    update();
    return { update: update };
  }

  function pulseGlow(el) {
    if (!el || !canAnimate(el)) {
      return;
    }
    var from = parseFloat(getComputedStyle(el).opacity) || 0;
    drop(el, 'pwFade');
    var anim = el.animate([
      { opacity: from, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' },
      { opacity: 1, offset: 0.25, easing: 'cubic-bezier(0.45, 0, 0.55, 1)' },
      { opacity: 0 }
    ], { duration: GLOW_MS });
    el.pwFade = anim;
    anim.finished.then(function() {
      if (el.pwFade === anim) {
        el.pwFade = null;
      }
    }, noop);
  }

  function watchTaps(mark, glow) {
    var press = null;
    mark.addEventListener('pointerdown', function(e) {
      press = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    });
    mark.addEventListener('pointerup', function(e) {
      if (press && e.timeStamp - press.at < 400 && Math.abs(e.clientX - press.x) < 10 && Math.abs(e.clientY - press.y) < 10) {
        pulseGlow(glow);
      }
      press = null;
    });
    mark.addEventListener('pointercancel', function() {
      press = null;
    });
  }

  /* Confetti: the effect Telegram's apps play when Premium is bought, once, over the Done step.
     The motion follows ConfettiView of Telegram for iOS. */

  var CONFETTI_COLORS = ['#56ce6b', '#cd89d0', '#1e9aff', '#ff8724'];
  // Pieces fall from above over the whole width and fly up from two cannons under the view.
  var CONFETTI_TOP = 70;
  var CONFETTI_SIDE = 40;
  // The three kinds of cannon pieces start a moment apart.
  var CONFETTI_DELAYS = [0, 0.01, 0.08];
  // The cannons stand at the bottom corners of a stage this wide at most, centred in the view.
  var CONFETTI_STAGE = 600;
  // The phone screen ConfettiView's numbers are given for.
  var CONFETTI_SCREEN = { width: 414, height: 896 };

  function between(low, high) {
    return low + Math.random() * (high - low);
  }

  function confetti() {
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext ? canvas.getContext('2d') : null;
    var w = window.innerWidth;
    // Inside a site the view is the frame, which takes the height of the page.
    var h = embedded ? Math.ceil(ui.page.getBoundingClientRect().height) : window.innerHeight;
    if (current !== 'done' || reducedMotion() || !ctx || !w || !h || !window.requestAnimationFrame) {
      return;
    }
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.className = 'pw-confetti';
    canvas.style.height = h + 'px';
    canvas.setAttribute('aria-hidden', 'true');
    ui.page.appendChild(canvas);

    var pieces = [];
    function add(image, kind, x, y, vx, vy, mass) {
      // image: a circle (0 to 3) or a capsule (4 to 7), by colour.
      pieces.push({ x: x, y: y, vx: vx, vy: vy, turn: 0, spin: between(1, 6), mass: mass, image: image % 8, kind: kind, scale: between(0.8, 1.6) });
    }
    // The cannons fire from a screen that reaches under the view, so every piece comes in through the bottom edge.
    var deep = (h + 125) / 0.9;
    var i;
    var rain = Math.round(CONFETTI_TOP * Math.min(Math.max(w / CONFETTI_SCREEN.width, 1), 4));
    for (i = 0; i < rain; i++) {
      add(i, 0, Math.random() * w, between(-deep, 0), 0, between(3, 5), between(40, 50));
    }
    var stage = Math.min(w, CONFETTI_STAGE);
    var sideY = deep * 0.9;
    var speed = (2400 * deep) / CONFETTI_SCREEN.height;
    var aim = Math.PI / 2 + Math.atan(sideY / (stage * 0.8));
    for (var side = 0; side < 2; side++) {
      var baseX = (w - stage) / 2 + (side ? stage + 115 : -115);
      for (i = 0; i < CONFETTI_SIDE; i++) {
        var around = between(0, Math.PI * 2);
        var off = between(0, 115);
        var v = between(1.1, 1.3) * speed;
        var angle = between(aim - 0.09, aim + 0.09);
        add(i, i % 3, baseX + Math.cos(around) * off, sideY + Math.sin(around) * off, (side ? -1 : 1) * v * Math.sin(angle), v * Math.cos(angle),
          between(110, 120));
      }
    }

    var slowdown = [0.33, NaN, NaN];
    var falling = [false, false, false];
    var steps = [0, 0, 0];
    var turbulence = [];
    var time = 0;
    var prev = 0;
    function frame(now) {
      var dt = prev ? Math.min(0.05, Math.max(0, (now - prev) / 1000)) : 0;
      var t;
      prev = now;
      for (t = 0; t < 3; t++) {
        var local = time - CONFETTI_DELAYS[t];
        var s = local - slowdown[t];
        // Time runs at 80 % for 0.7 s once a kind starts to fall, eased in over 0.05 s and out over 0.2 s.
        var ramp = s >= 0 && s <= 0.7 ? (s < 0.05 ? s / 0.05 : s >= 0.5 ? 1 - (s - 0.5) / 0.2 : 1) : 0;
        steps[t] = local < 0 ? 0 : dt * (1 - 0.2 * ramp * ramp);
      }
      time += dt;
      for (t = 0; t < 20; t++) {
        turbulence[t] = (Math.random() * 32 - 16) * 60;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      var live = false;
      var moved = 0;
      pieces.forEach(function(p) {
        var step = steps[p.kind];
        // Not started yet: the piece is still to come.
        if (!step) {
          live = true;
          return;
        }
        p.x += p.vx * step;
        p.y += p.vy * step;
        p.turn += p.spin * step;
        p.vy += 9.8 * p.mass * step;
        if (p.vy < 0) {
          // 0.93 per 60 Hz step, at any frame rate.
          var damping = Math.pow(0.93, step * 60);
          p.vx *= damping;
          p.vy *= damping;
        } else {
          p.vx += turbulence[moved % 20] * step;
          falling[p.kind] = true;
        }
        moved++;
        if (p.vy < 0 || p.y < h + 30) {
          live = true;
        }
        var k = p.scale * dpr;
        var cos = Math.cos(p.turn) * k;
        var sin = Math.sin(p.turn) * k;
        ctx.setTransform(cos, sin, -sin, cos, p.x * dpr, p.y * dpr);
        ctx.fillStyle = CONFETTI_COLORS[p.image % 4];
        ctx.beginPath();
        // An 8 px circle, or a 2 by 6 px capsule.
        if (p.image < 4) {
          ctx.arc(0, 0, 4, 0, Math.PI * 2);
        } else {
          ctx.arc(0, -2, 1, Math.PI, 0);
          ctx.arc(0, 2, 1, 0, Math.PI);
        }
        ctx.fill();
      });
      for (t = 1; t < 3; t++) {
        if (falling[t] && slowdown[t] !== slowdown[t]) {
          slowdown[t] = Math.max(0, time - CONFETTI_DELAYS[t]);
        }
      }
      if (live && current === 'done' && canvas.parentNode) {
        window.requestAnimationFrame(frame);
      } else if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
    }
    window.requestAnimationFrame(frame);
  }

  /* Public interface */

  // The list is the account's while its last answer stands: not after a failed or blocked one.
  function listed() {
    var status = plans.status === 'checking' && plans.recheck ? plans.recheck : plans.status;
    return plans.account && status !== 'failed' && status !== 'blocked';
  }

  var stateFields = {
    step: function() {
      return current;
    },
    plan: function() {
      return listed() ? selectedPlan().value : null;
    },
    plans: function() {
      return listed() ? ui.plans.map(cellInfo) : [];
    },
    purpose: function() {
      return listed() ? plans.purpose : null;
    },
    recipient: function() {
      var to = listed() && plans.purpose === 'gift' ? gift.recipient : null;
      return to ? { id: to.id, name: to.name, username: to.username, picture: to.picture } : null;
    },
    user: function() {
      var user = login.state === 'signed' ? login.user : null;
      return user ? { name: user.name, picture: user.picture, demo: user.demo, id_token: login.token } : null;
    }
  };

  // state() returns a snapshot; the same fields read live as state.step, state.plan and so on.
  function publicState() {
    var out = {};
    Object.keys(stateFields).forEach(function(key) {
      out[key] = stateFields[key]();
    });
    return out;
  }
  Object.keys(stateFields).forEach(function(key) {
    Object.defineProperty(publicState, key, { enumerable: true, get: stateFields[key] });
  });

  // For a host on the same origin: the theme at once, inside the host's own transition if it has one.
  function setTheme(dark) {
    dark = !!dark;
    if (wipe) {
      wipe.want = dark;
      if (wipe.vt && typeof wipe.vt.skipTransition === 'function') {
        wipe.vt.skipTransition();
      }
    }
    setDark(dark);
    return new Promise(function(resolve) {
      afterPaint(function() {
        resolve(dark);
      });
    });
  }

  window.PremiumWeb = {
    go: go,
    onStep: onStep,
    state: publicState,
    setTheme: setTheme,
    post: post,
    track: track,
    t: t
  };

  /* Start */

  function init() {
    readOrigins();
    if (window.premiumLoginConfig) {
      post('login_config', window.premiumLoginConfig);
    }
    var screen = doc.querySelector('.screen');
    Array.prototype.forEach.call(screen.attributes, function(attr) {
      if (attr.name.indexOf('data-t-') === 0) {
        strings[attr.name.slice(7)] = attr.value;
      }
    });
    function one(sel) {
      return screen.querySelector(sel);
    }
    ui.page = screen;
    ui.stepsBox = one('.pw-steps') || screen;
    ui.live = doc.getElementById('pm-live');
    ui.steps = Array.prototype.slice.call(screen.querySelectorAll('.pw-step'));
    ui.stepByName = {};
    ui.steps.forEach(function(el) {
      ui.stepByName[el.getAttribute('data-step')] = el;
    });
    STEPS = ui.steps.map(function(el) {
      return el.getAttribute('data-step');
    });
    ui.back = one('.js-back');
    ui.theme = one('.js-theme');
    ui.chips = one('.js-chips');
    ui.more = one('.js-more');
    ui.moreCta = one('.js-more-cta');
    ui.plans = Array.prototype.slice.call(screen.querySelectorAll('.js-plan-option'));
    ui.planBody = one('.js-plans');
    ui.plansLine = one('.js-plans-line');
    ui.plansNotice = one('.js-plans-notice');
    ui.plansAvatar = one('.js-plans-avatar');
    ui.plansUser = one('.js-plans-user');
    ui.blocked = one('.js-blocked');
    ui.blockedText = one('.js-blocked-text');
    ui.blockedLink = one('.js-blocked-link');
    ui.plansRetry = one('.js-plans-retry');
    ui.plansSelf = one('.js-plans-self');
    ui.plansRecipient = one('.js-plans-recipient');
    ui.recipientAvatar = one('.js-recipient-avatar');
    ui.recipientName = one('.js-recipient-name');
    ui.recipientUsername = one('.js-recipient-username');
    ui.payUsername = one('.js-pay-username');
    ui.terms = one('.js-terms');
    ui.termsGift = one('.js-terms-gift');
    ui.choose = Array.prototype.slice.call(screen.querySelectorAll('.js-choose'));
    ui.choiceAvatar = one('.js-choice-avatar');
    ui.choiceUser = one('.js-choice-user');
    ui.choiceMore = one('.js-choice-more');
    ui.choiceLink = one('.js-choice-link');
    ui.recipientForm = one('.js-recipient');
    ui.recipientDemo = one('.js-recipient-demo');
    ui.recipientInput = one('.js-recipient-input');
    ui.recipientStatus = one('.js-recipient-status');
    ui.recipientNext = one('.js-recipient-next');
    ui.payUserNote = one('.js-pay-user-note');
    ui.doneAgain = one('.js-done-again');
    ['choice', 'plans', 'pay', 'done'].forEach(function(name) {
      ui[name + 'Lead'] = ui.stepByName[name].querySelector('.js-step-lead');
      leads[name] = ui[name + 'Lead'].textContent;
    });
    leads.recipientHint = ui.recipientStatus.textContent;
    ui.login = one('.js-login');
    ui.demo = one('.js-demo');
    ui.auth = one('.js-auth');
    ui.user = one('.js-user');
    ui.avatar = one('.js-avatar');
    ui.userName = one('.js-user-name');
    ui.userNote = one('.js-user-note');
    ui.status = one('.js-status');
    ui.retry = one('.js-retry');
    ui.cancel = one('.js-cancel');
    ui.purchase = one('.js-purchase');
    ui.payPlan = one('.js-pay-plan');
    ui.payPrice = one('.js-pay-price');
    ui.payChange = one('.js-pay-change');
    ui.payAvatar = one('.js-pay-avatar');
    ui.payUser = one('.js-pay-user');
    ui.payDemo = one('.js-pay-demo');
    ui.payCreate = one('.js-pay-create');
    ui.payFlow = one('.js-pay-flow');
    ui.payLine = one('.js-pay-line');
    ui.payStatus = one('.js-pay-status');
    ui.payMethods = one('.js-pay-methods');
    ui.payRecovery = one('.js-pay-recovery');
    ui.payConfirm = one('.js-pay-confirm');
    ui.payFrame = one('.js-pay-frame');
    ui.payWait = one('.js-pay-wait');
    ui.done = one('.js-done');

    window.addEventListener('message', onMessage);

    ui.theme.setAttribute('aria-pressed', root.classList.contains('theme-dark') ? 'true' : 'false');
    ui.theme.addEventListener('click', function() {
      var dark = wipe ? !wipe.want : !root.classList.contains('theme-dark');
      themeChoice = dark ? 'dark' : 'light';
      store('localStorage', THEME_KEY, themeChoice);
      wipeTheme(dark);
    });

    screen.addEventListener('click', function(e) {
      var target = e.target.closest ? e.target.closest('[data-go]') : null;
      if (target && screen.contains(target)) {
        go(target.getAttribute('data-go'));
      }
    });
    ui.back.addEventListener('click', goBack);
    ui.more.addEventListener('click', function() {
      setFeaturesOpen(ui.more.getAttribute('aria-expanded') !== 'true');
    });

    // The cells in the markup are the demo's sample list and the template of a cell.
    plans.sample = ui.plans.map(function(radio) {
      var plan = cellInfo(radio);
      plan.selected = radio.defaultChecked;
      return plan;
    });
    plans.template = cellOf(ui.plans[0]).cloneNode(true);
    plans.template.querySelector('.js-plan-option').removeAttribute('checked');
    var badge = screen.querySelector('.js-plan-option ~ * .badge');
    plans.badge = badge ? badge.cloneNode(false) : doc.createElement('span');
    plans.badge.className = plans.badge.className || 'badge';
    ui.planBody.addEventListener('change', function(e) {
      if (e.target.classList.contains('js-plan-option')) {
        onPlanChange(e);
      }
    });

    ui.auth.addEventListener('click', onAuthClick);
    ui.retry.addEventListener('click', function() {
      if (!realMode()) {
        setLogin('idle', '');
        ui.auth.focus();
        return;
      }
      location.reload();
    });
    ui.plansRetry.addEventListener('click', function() {
      refreshPlans('retry');
    });
    // A blocked popup never reports back, so waiting must stay escapable.
    ui.cancel.addEventListener('click', function() {
      var lib = window.Telegram && window.Telegram.Login;
      if (lib && typeof lib.close === 'function') {
        try {
          lib.close();
        } catch (e) {}
      }
      setLogin('idle', '');
      ui.auth.focus();
    });
    var logoutBusy = false;
    Array.prototype.forEach.call(screen.querySelectorAll('.js-logout'), function(button) {
      button.addEventListener('click', function() {
        if (logoutBusy) {
          return;
        }
        logoutBusy = true;
        api('logOut', {}, function(result) {
          logoutBusy = false;
          if (!result || !result.ok) {
            setLogin('signed', t('error'));
            return;
          }
          window.premiumApiHash = result.api_hash || window.premiumApiHash;
          post('auth_state', {
            api_hash: window.premiumApiHash,
            login_nonce: result.login_nonce || ''
          });
          if (result.login_nonce) {
            login.nonce = result.login_nonce;
            if (realMode() && login.libState === 'ready') {
              initLibrary();
            }
          }
          setLogin('idle', t('logged-out'));
          // A library that failed while a kept account was signed in is asked for again: the button needs it.
          if (realMode() && login.libState === 'failed') {
            loadLibrary();
          }
          ui.auth.focus();
        });
      });
    });
    ui.choose.forEach(function(button) {
      button.addEventListener('click', onChoose);
    });
    ui.recipientForm.addEventListener('submit', onRecipient);
    ui.recipientInput.addEventListener('input', function() {
      // A refusal is about the username that was sent: it goes when the field changes.
      if (ui.recipientStatus.classList.contains('is-error')) {
        recipientLine('');
      }
    });
    one('.js-recipient-change').addEventListener('click', function() {
      moveTo('recipient');
    });
    ui.doneAgain.addEventListener('click', onDoneAgain);
    ui.purchase.addEventListener('click', onPurchase);
    ui.payChange.addEventListener('click', function() {
      moveTo('plans');
    });
    ui.payCreate.addEventListener('click', eFiatCreateOrder);
    ui.stepByName.pay.addEventListener('click', function(e) {
      var target = e.target.closest ? e.target.closest('.js-pay-method') : null;
      if (target) {
        e.preventDefault();
        fiatOpenMethod(target.getAttribute('data-method'));
      }
    });
    one('.js-confirm-yes').addEventListener('click', function() {
      closeConfirm(true);
    });
    one('.js-confirm-no').addEventListener('click', function() {
      closeConfirm(false);
    });
    ui.done.addEventListener('click', function() {
      var url = metaContent('premium-done-url');
      if (/^https:\/\//i.test(url)) {
        window.open(url, '_top');
      }
    });

    login.lang = root.getAttribute('lang') || 'en';
    configureLogin({ client_id: metaContent('premium-login-client-id') });
    ui.demo.hidden = realMode();
    restoreGift();
    renderPurpose();
    restoreUser();
    onStep('pay', { enter: enterPay, leave: leavePay });
    onStep('recipient', { enter: enterRecipient, leave: leaveRecipient });
    onStep('done', { enter: enterDone });

    var first = stepFromHash();
    if (!first && STEPS.indexOf(params.step) >= 0) {
      first = params.step;
    }
    first = first || 'premium';
    firstStep = first;
    // A reload on Payment waits on Login for the account's list, then continues while the chosen plan is in it.
    plans.resume = resumeStep();
    // A reload keeps what the entry knew of itself.
    var kept = history.state;
    if (kept && typeof kept.place === 'number') {
      place = kept.place;
      turned = !!kept.turned;
    }
    keep(first);
    show(first, false);
    window.addEventListener('popstate', onHistory);
    window.addEventListener('hashchange', onHistory);

    var head = one('.pw-head');
    var mark = one('.pm-mark');
    ui.field = createField(head, mark);
    watchTaps(mark, one('.js-glow'));
    startStar();

    // Changes inside a step ease; while the list closes inside a site the frame already has its closed height.
    var remeasure = function() {
      if (!(list.anims && !list.open && embedded)) {
        measure(SWAP_IN_MS);
      }
    };
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(remeasure).observe(screen);
    } else {
      window.addEventListener('resize', remeasure);
    }
    window.addEventListener('load', remeasure);
    measure();
    post('ready');
    track('page_view', { step: first, mode: realMode() ? 'real' : 'demo' });
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
