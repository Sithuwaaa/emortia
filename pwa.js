/* The page's half of the service worker: clear out what went before,
   register the one at the root, and offer to install.

   The clearing-out is the important part. Six workers had accumulated on
   this origin, one of them answering every request from its own cache -
   which is how the site came to insist an anon key was missing while the
   key sat in the file. Any registration whose scope is not the root is
   from that era and goes, every load, before anything else happens.

   Everything here is defensive on purpose. A page that throws on line one
   of this file is a page that never registers a worker and never cleans
   one up, and on a home-screen app nobody can reach developer tools to
   find out why. */
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) { window.Emortia = window.Emortia || {}; return; }

  var ROOT = new URL('/', location.origin).href;
  var API = window.Emortia = window.Emortia || {};
  var ready = null;

  /* Scopes that are allowed to keep their own worker. The clock at
     /attendance/clock/ is a separate installed app with its own manifest,
     its own icon and its own cache, so that the crews get the clock on the
     home screen rather than the whole site - and its worker must survive
     this sweep. Anything not on this list, and not the root, is from the
     era of one worker per tool and goes. */
  var KEEP = [ROOT, new URL('/attendance/clock/', location.origin).href];

  /* ---- 1. the old ones ---- */
  function sweep() {
    return navigator.serviceWorker.getRegistrations().then(function (regs) {
      var old = regs.filter(function (r) { return KEEP.indexOf(r.scope) < 0; });
      if (!old.length) return 0;
      console.info('[pwa] removing ' + old.length + ' worker(s) from before the root one');
      return Promise.all(old.map(function (r) { return r.unregister().catch(function () {}); }))
        .then(function () { return old.length; });
    }).catch(function () { return 0; });
  }

  /* Caches from the old workers, by the names they used. Ours all start
     with `emortia-`; anything else on this origin was theirs. */
  function sweepCaches() {
    if (!window.caches || !caches.keys) return Promise.resolve();
    return caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        /* ours, and the clock's - which is a separate app with its own
           worker and must not be emptied by this one */
        return k.indexOf('emortia-') !== 0 && k.indexOf('tooway-clock-') !== 0;
      }).map(function (k) {
        console.info('[pwa] dropping stale cache ' + k);
        return caches.delete(k);
      }));
    }).catch(function () {});
  }

  /* ---- 2. ours ---- */
  function register() {
    /* updateViaCache:'none' means the browser never serves sw.js itself out
       of the HTTP cache, so a bad worker is always one deploy from fixed. */
    return navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(function (reg) {
        /* Ask on every load and when the tab comes back, rather than waiting
           for the browser's own daily check. */
        var poke = function () { reg.update().catch(function () {}); };
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') poke();
        });
        setTimeout(poke, 1000);
        return reg;
      })
      .catch(function (e) { console.warn('[pwa] registration failed', e); });
  }

  /* One reload when a genuinely new worker takes over - never on the first
     install, where there was no controller to replace, or the first visit
     turns into a loop. */
  var had = !!navigator.serviceWorker.controller, reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!had || reloading) return;
    reloading = true;
    location.reload();
  });

  ready = sweep().then(sweepCaches).then(register);

  /* ---- 3. songs kept for offline ----
     The worker does the fetching; this is the doorbell. Nothing is saved
     unless somebody asks for it by name. */
  function ask(msg) {
    return new Promise(function (resolve, reject) {
      navigator.serviceWorker.ready.then(function (reg) {
        var sw = reg.active || navigator.serviceWorker.controller;
        if (!sw) return reject(new Error('no worker yet'));
        var ch = new MessageChannel(), done = false;
        var t = setTimeout(function () { if (!done) { done = true; reject(new Error('timed out')); } }, 120000);
        ch.port1.onmessage = function (e) { if (done) return; done = true; clearTimeout(t); resolve(e.data); };
        sw.postMessage(msg, [ch.port2]);
      }, reject);
    });
  }

  API.saved = function () {
    return ask({ type: 'audio-list' }).then(function (r) { return (r && r.urls) || []; })
      .catch(function () { return []; });
  };
  API.save = function (url) {
    return ask({ type: 'save-audio', url: new URL(url, location.href).pathname })
      .then(function (r) { if (!r || !r.ok) throw new Error((r && r.error) || 'could not save'); return true; });
  };
  API.drop = function (url) {
    return ask({ type: 'drop-audio', url: new URL(url, location.href).pathname }).then(function () { return true; });
  };
  API.version = function () {
    return ask({ type: 'version' }).then(function (r) { return r && r.version; }).catch(function () { return null; });
  };

  /* ---- 3b. staying inside the app ----

     Installed on Android, a target="_blank" link does not open a tab - it
     opens a second standalone window with a history of one. Back from
     there has nowhere to go, so it closes the window, and from the user's
     side the app has simply quit to the home screen.

     So when the app is installed, same-origin links open in the same
     window and the history builds the way it does everywhere else. This
     runs on the capture phase over the whole document, which makes it a
     net under every link on every page - the tool cards, anything a tool
     draws, anything added later - rather than a list to keep in step.

     Left alone: other people's sites, downloads, and any click where the
     user has asked for a new window themselves (ctrl, shift, middle). */
  function standalone() {
    try {
      return matchMedia('(display-mode: standalone)').matches ||
             matchMedia('(display-mode: fullscreen)').matches ||
             matchMedia('(display-mode: minimal-ui)').matches ||
             navigator.standalone === true;
    } catch (e) { return navigator.standalone === true; }
  }
  API.standalone = standalone;

  document.addEventListener('click', function (e) {
    if (!standalone()) return;
    if (e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var t = (a.getAttribute('target') || '').toLowerCase();
    if (t !== '_blank' && t !== '_new') return;
    if (a.hasAttribute('download')) return;

    var url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    if (url.origin !== location.origin) return;          // someone else's site
    if (!/^https?:$/.test(url.protocol)) return;         // mailto:, tel:, blob:

    e.preventDefault();
    location.href = url.href;
  }, true);

  /* ---- 3c. the Android back button ----

     In the installed Android shell something has to answer the back press,
     and until this was written nothing did: Capacitor's core has no back
     handling of any kind - no onBackPressed, no OnBackPressedCallback, no
     onBackInvokedCallback - so the press reached the bare Activity, which
     finished it. One press quit the app from anywhere, including three
     pages deep inside a tool, and relaunching went back to the start.

     WHY THE ANSWER IS HERE AND NOT IN MainActivity. android/ is
     gitignored and `cap sync` rewrites it, so a native override would be
     wiped by the next build with nothing to say it had gone. This file is
     loaded by /app/ and by every tool page, so one listener covers all of
     them.

     WHY THE LISTENER IS NOT OPTIONAL. @capacitor/app's Android side
     enables its OnBackPressedCallback whether or not JavaScript is
     listening, so it swallows the press either way. With no listener it
     goes back when the WebView can and does NOTHING when it cannot -
     which at /app/ would be a back button that is simply dead. The
     "otherwise exit" half exists only because this says so.

     NO BUNDLER, AND NONE NEEDED. Nothing on this site is bundled. The
     native shell injects Capacitor.addListener and
     Capacitor.nativeCallback before any page script runs and they reach
     the native plugin directly; the npm package is installed so that
     `cap sync` registers the Android half, and its JavaScript is never
     served to a browser.

     canGoBack is computed by the native WebView, which is the only thing
     that actually knows. history.length is consulted only if a shell ever
     sends no canGoBack: it counts forward entries too, so it is a
     fallback and not a preference. */
  var backWired = false;
  function wireBack() {
    var cap = window.Capacitor;
    if (backWired || !cap || !cap.addListener || !cap.nativeCallback) return;
    if (!cap.isNativePlatform || !cap.isNativePlatform()) return;
    backWired = true;
    cap.addListener('App', 'backButton', function (ev) {
      var can = ev && typeof ev.canGoBack === 'boolean' ? ev.canGoBack : history.length > 1;
      if (can) { history.back(); return; }
      cap.nativeCallback('App', 'exitApp', {});
    });
  }
  wireBack();
  /* The bridge is injected ahead of page scripts, so the call above is
     normally the one that lands. The retry costs one event and covers the
     case where it is not. */
  if (!backWired) window.addEventListener('load', wireBack);

  /* ---- 4. installing ----
     The event only fires where the browser is willing, and never once the
     app is already installed, so its arrival is the whole test. */
  var deferred = null;
  API.canInstall = function () { return !!deferred; };
  API.installed = function () {
    return matchMedia('(display-mode: standalone)').matches ||
           matchMedia('(display-mode: minimal-ui)').matches ||
           navigator.standalone === true;
  };
  API.install = function () {
    if (!deferred) return Promise.resolve(false);
    var p = deferred; deferred = null;
    p.prompt();
    return p.userChoice.then(function (c) {
      var ok = c && c.outcome === 'accepted';
      if (!ok) deferred = p;                 // said no; let them find it again later
      announce();
      return ok;
    });
  };

  function announce() {
    try {
      window.dispatchEvent(new CustomEvent('emortia:install-state', {
        detail: { canInstall: !!deferred && !API.installed(), installed: API.installed() }
      }));
    } catch (e) {}
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    announce();
  });
  window.addEventListener('appinstalled', function () { deferred = null; announce(); });

  API.ready = ready;
})();
