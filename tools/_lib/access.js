/* access.js - who may open the tools.

   A username and a password, checked against the salted hashes in
   access-config.js, and a session that lasts seven days.

   Nothing here is a substitute for a server, and nothing here is what
   actually refuses. The policies do - migration 015 for the three tiers, 016
   for the last two datasets that were still files. This decides what to draw;
   the database decides what may be read. When they disagree the database
   wins, which is the way round it has to be, because everything in this file
   is running on somebody else's machine.

   Load access-config.js before this file. owner.js, if present, is honoured:
   the owner is never locked out of their own tools. */
(function () {
  'use strict';

  var KEY   = 'emortia_access_v1';
  var USERS = (window.ACCESS_USERS || []);
  var EPOCH = String(window.ACCESS_EPOCH == null ? 1 : window.ACCESS_EPOCH);
  var DAYS  = Number(window.ACCESS_DAYS || 7);
  var MS    = DAYS * 24 * 60 * 60 * 1000;

  /* ---------------------------------------------------------- hashing ---- */

  var hex = function (buf) {
    return Array.prototype.map.call(new Uint8Array(buf),
      function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  };
  var unhex = function (s) {
    var out = new Uint8Array(String(s).length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  };
  var randomSalt = function () { return hex(crypto.getRandomValues(new Uint8Array(16))); };

  /* PBKDF2 rather than a bare SHA-256: the hashes sit in a public file, and a
     bare hash of a short password is a lookup away from the password. */
  async function derive(password, saltHex, iter) {
    var key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password),
      'PBKDF2', false, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: unhex(saltHex), iterations: iter || 210000, hash: 'SHA-256' }, key, 256);
    return hex(bits);
  }
  /* compare without leaking where two strings start to differ */
  function same(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return false;
    var d = 0;
    for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  }

  /* ---------------------------------------------------------- session ---- */

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
  }
  function write(v) {
    try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {}
  }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }

  /* A session is good while it has not run out and while it still carries the
     epoch it was issued under. Changing ACCESS_EPOCH ends every one of them. */
  function session() {
    var s = read();
    if (!s || !s.user || !s.until) return null;
    if (String(s.epoch) !== EPOCH) { clear(); return null; }
    if (Date.now() > s.until) { clear(); return null; }
    return s;
  }
  /* Owner mode is a property of the account now, not a passphrase in the URL.
     Whoever is named in ACCESS_OWNERS gets it by signing in as themselves. */
  function owners() {
    return (window.ACCESS_OWNERS || []).map(function (n) { return String(n).trim().toLowerCase(); });
  }
  /* Matched on the name or on the whole address, because the same person may
     sign up as "Sithuwaaa" or as their real inbox and should be the owner
     either way. */
  /* WHICH OF THE TWO SAID SO. They do not mean the same thing, and anything
     that tells the user they are the owner has to be able to say which:

       'role'  profiles.role came back 'owner'. is_owner() in the database
               agrees, so the writes will go through as well as the drawing.
       'list'  the server has not said so. This is the local ACCESS_OWNERS
               list, which the DATABASE HAS NEVER HEARD OF - it cannot, the
               list is a browser global. The policies in migration 015 are
               what enforce it; this only decides what to draw. Provisional,
               and not an entitlement.
       null    not the owner.

     The 'list' branch is kept deliberately. profiles.role arrives from
     my_profile() a moment after the session does, and without the fallback a
     slow or failed answer locks the owner out of their own site. It grants
     the interface and nothing else, so the cost of being wrong is a page
     that draws controls the database then refuses. */
  function ownerBy() {
    var s = session();
    if (!s) return null;
    if (s.role === 'owner') return 'role';
    var list = owners();
    var name = String(s.user || '').trim().toLowerCase();
    var mail = String(s.email || '').trim().toLowerCase();
    return (list.indexOf(name) > -1 || (!!mail && list.indexOf(mail) > -1)) ? 'list' : null;
  }
  function isOwner() { return ownerBy() !== null; }

  /* ------------------------------------------------------------- the role

     profiles.role is 'owner', 'staff' or null, and null reaches nothing above
     the public tier. The browser learns it from my_profile() on the way in -
     it is not in the session token, and nothing here could be trusted with it
     if it were. The policies in migration 015 are what enforce it; this only
     decides what to draw.

     roleKnown is the difference between "the server said null" and "the
     server has not been asked yet". They are not the same thing: a session
     made before migration 015 has no role in it at all, and treating that as
     null would lock the team out of tools the database is still perfectly
     willing to serve them. Unknown falls back to the old rule - signed in is
     staff - and the moment the server does answer, its answer wins. */
  function isStaff() {
    var s = session();
    if (!s) return false;
    if (isOwner()) return true;
    if (!s.roleKnown) return true;              // pre-015 session, old rule
    return s.role === 'staff' || s.role === 'admin';
  }
  function myRole() {
    var s = session();
    if (!s) return null;
    return isOwner() ? 'owner' : (s.role || null);
  }

  /* ------------------------------------------------------- the office admin

     A fourth role, added in migration 020. It reads exactly what staff read -
     the new role opens nothing up - and it writes on the two tools that are
     somebody's daily clerical job rather than the owner's record of something:
     naming faces on the attendance sheet, keeping the directory current.

     EDITABLE is the whole of it - both what they may change and, since
     migration 021, the whole of what they may reach. An admin is not staff for
     reading purposes: staff read the entire tooway tier, which is site access
     permissions, NIC numbers, mobiles, ESN records and the materials list, and
     keeping two tools has never needed any of that.

     It is a list rather than a rule because the next tool added should have to
     be put on it deliberately. Device links are not here and are not a tool: a
     link is a standing permission to file attendance from a phone, and those
     stay with the owner.

     As everywhere else in this file, this decides what to draw. The policies
     in 020 decide what the database will actually accept. */
  var EDITABLE = ['tool:attendance', 'tool:team'];
  function isAdmin() {
    return myRole() === 'admin';
  }
  function mayEdit(feature) {
    if (isOwner()) return true;
    return isAdmin() && EDITABLE.indexOf(feature) > -1;
  }

  /* ---------------------------------------------------------- who may in

     Having an account and being allowed to use it are two different things.
     ACCESS_ALLOW is the second one: a short list of the people this site is
     for. It is checked after the password, so a name that is not on it takes
     exactly as long to refuse as a wrong password and gives away nothing
     about whether the account exists.

     This is a lock on the site, not on the data. The data is protected by
     row level security in Supabase, which is the only place a check cannot
     be edited out by whoever is holding the page. */
  function allowList() {
    var l = window.ACCESS_ALLOW;
    if (!Array.isArray(l)) return null;             // undefined: anyone with an account
    return l.map(function (n) { return String(n).trim().toLowerCase(); });
  }
  /* An account carrying a role in the database may sign in, whatever the list
     says. The list was written when there was no role column and it was the
     only answer to "who?"; now profiles.role is that answer, and it is the one
     the policies read. Keeping the list as the only gate meant every account
     added had to be added twice - once in Supabase and once in a file that has
     to be committed and deployed - and the second half was forgotten, which is
     why an admin with the role correctly set was told the account cannot open
     this site.

     A role is still only ever set by the owner in SQL, so this is not a way in;
     it is the same permission, read from the place that already holds it. An
     account with no role is unchanged: the list decides, and off the list it
     opens nothing. */
  function mayUse(name, email, role) {
    if (role === 'staff' || role === 'admin' || role === 'owner') return true;
    var list = allowList();
    if (!list) return true;
    var n = String(name || '').trim().toLowerCase();
    var m = String(email || '').trim().toLowerCase();
    return list.some(function (a) {
      if (a.charAt(0) === '@') return !!m && m.slice(-a.length) === a;
      /* a bare name matches the name, the address, and the address that name
         resolves to - so 'tooway' covers tooway@emortia.local either way */
      return a === n || a === m || (a.indexOf('@') < 0 && asEmail(a) === m);
    });
  }
  var NOT_ALLOWED = 'That account cannot open this site. Ask Sithara if you should have access.';

  function signedIn() { return !!session(); }
  function currentUser() { var s = session(); return s ? s.user : null; }
  /* the name to write on records: ACCESS_NAMES (access-config.js) when the username is listed there,
     the username itself otherwise */
  function currentName() {
    var u = currentUser(); if (!u) return null;
    var map = window.ACCESS_NAMES || {}, k = String(u).toLowerCase();
    for (var key in map) if (String(key).toLowerCase() === k && map[key]) return String(map[key]);
    return u;
  }
  /* only shown back to the person it belongs to, on their own profile */
  function currentEmail() { var s = session(); return s ? (s.email || '') : ''; }
  function daysLeft() {
    var s = session();
    if (!s) return null;
    return Math.max(0, Math.ceil((s.until - Date.now()) / (24 * 60 * 60 * 1000)));
  }

  /* ---------------------------------------------------- where accounts live

     Supabase when it is configured, which is what makes signing up possible at
     all: an account has to be recorded somewhere both devices can see, and a
     static site has nowhere to put it. The list in access-config.js stays as
     the fallback for when Supabase is not reachable. */
  function remote() { return !!(window.DB && window.DB.configured && window.DB.configured()); }

  /* Supabase keys accounts by email. A bare name is given a domain so that
     "sithuwaaa" and "sithuwaaa@…" are the same account either way - but a real
     address is worth using, because it is the only way to recover a password. */
  function asEmail(id) {
    id = String(id || '').trim();
    if (!id) return '';
    if (id.indexOf('@') > -1) return id.toLowerCase();
    return id.toLowerCase().replace(/[^a-z0-9._-]+/g, '') + '@' + (window.ACCESS_DOMAIN || 'emortia.local');
  }
  var nameOf = function (email) { return String(email || '').split('@')[0]; };

  /* role may be undefined - that is "not asked", not "none". See isStaff(). */
  function keep(user, email, role) {
    var rec = { user: user, email: email || '', epoch: EPOCH,
                since: Date.now(), until: Date.now() + MS };
    if (role !== undefined) { rec.role = role || null; rec.roleKnown = true; }
    write(rec);
  }

  async function localSignIn(user, password) {
    user = String(user || '').trim().toLowerCase();
    var rec = USERS.filter(function (u) {
      return String(u.user || '').trim().toLowerCase() === user; })[0];
    /* Do the work even when there is no such user, so a wrong username and a
       wrong password take the same time and tell an outsider the same thing. */
    var probeSalt = rec ? rec.salt : '00000000000000000000000000000000';
    var got = await derive(password, probeSalt, rec ? rec.iter : 210000);
    if (!rec || !same(got, rec.hash)) return { ok: false, error: 'That username and password do not match.' };
    if (!mayUse(rec.user, asEmail(rec.user))) return { ok: false, error: NOT_ALLOWED };
    keep(rec.user);
    return { ok: true, user: rec.user };
  }

  /* Nothing on screen should name a table, a bucket or a schema. Everyone gets
     a sentence about what to do next; the owner gets the real message after it,
     because the owner is the one who has to act on it. */
  function tidy(message) {
    var m = String(message || '');
    var plain;
    if (/invalid login/i.test(m))      plain = 'That username and password do not match.';
    else if (/already registered/i.test(m)) plain = 'There is already an account with that name. Sign in instead.';
    else if (/password/i.test(m) && /least|short|6/i.test(m)) plain = 'Use a password of at least six characters.';
    else if (/valid email/i.test(m))   plain = 'That does not look like an email address.';
    else if (/rate limit|too many/i.test(m)) plain = 'Too many tries. Wait a minute and go again.';
    else if (/schema cache|does not exist|relation .* does not exist|could not find the table/i.test(m))
      plain = 'Names are not switched on yet. Sithara has one step left to do - nothing is wrong with what you typed.';
    else if (/duplicate|unique/i.test(m)) plain = 'That name is taken.';
    else if (/violates check|username_shape/i.test(m))
      plain = 'A name is 3 to 32 letters, numbers, dots, dashes or underscores.';
    else if (/jwt|not authenticated|row-level security|permission/i.test(m))
      plain = 'Your sign-in has run out. Reload the page and sign in again.';
    else if (/fetch|network|failed to|timeout/i.test(m))
      plain = 'No connection just now. Try again in a moment.';
    else plain = m || 'That did not work.';

    /* only append the raw thing when it says something the sentence does not */
    return (isOwner() && m && m !== plain) ? plain + '  (' + m + ')' : plain;
  }

  /* Signing in is the username and the password. The account is keyed by the
     address underneath, so a bare name is turned back into one first - nobody
     should have to remember which address they used months ago. An address
     still works, for anyone who would rather type it. */
  async function signIn(id, password) {
    id = String(id || '').trim();
    if (!id || !password) return { ok: false, error: 'Both a username and a password, please.' };
    if (!window.crypto || !crypto.subtle)
      return { ok: false, error: 'This browser will not do the maths over an insecure connection. Use https.' };

    if (remote()) {
      var email = id, uname = id;
      if (id.indexOf('@') < 0) {
        var found = null;
        try { found = await window.DB.emailForUsername(id); } catch (e) {}
        /* no such name: fall through with the made-up address so the attempt
           still takes the same time and says the same thing as a wrong password */
        email = found || asEmail(id);
      } else uname = nameOf(id);

      try {
        await window.DB.signIn(email, password);
        /* The name comes from the profile, not from the address. Somebody who
           signed up with sithuwaaathepage@gmail.com and then renamed
           themselves Sithuwaaa should be Sithuwaaa everywhere, including on
           the sign-in where they typed the address. */
        var who = id.indexOf('@') < 0 ? id : uname;
        /* undefined until the server says otherwise: a profile call that
           fails, or one answering from before migration 015, must not read as
           "this account has no role" */
        var role;
        try {
          var p = await window.DB.myProfile();
          if (p && p.username) who = p.username;
          if (p && 'role' in p) role = p.role || null;
        } catch (e2) {}
        /* Checked here rather than before the password, so being off the list
           and typing the wrong password look and take the same. Signed out
           again on the way past: an account that may not be here should not
           be left holding a Supabase session either. */
        if (!mayUse(who, email, role)) {
          try { if (window.DB && window.DB.signOut) await window.DB.signOut(); } catch (e3) {}
          return { ok: false, error: NOT_ALLOWED };
        }
        keep(who, email, role);
        /* One row per sign-in, so the Owner page can show which machines have
           been signed in on and when. Fire and forget - it names the account
           from the session on the server, not from anything passed here. */
        try { if (window.DB && window.DB.trackSignIn) window.DB.trackSignIn(); } catch (e4) {}
        return { ok: true, user: who };
      } catch (e) {
        /* a name only in the local list still works when the server says no */
        var local = await localSignIn(id, password);
        if (local.ok) return local;
        return { ok: false, error: tidy(e.message) };
      }
    }
    return localSignIn(id, password);
  }

  /* Making an account. Only Supabase can do this - the local list is a file in
     the repository and a browser cannot write to it. */
  /* Signing up asks for all three: a username to sign in with afterwards, an
     address so a confirmation and a password reset have somewhere to go, and
     a password. The username is carried on the account itself, and the server
     copies it into the table that turns names back into addresses. */
  async function signUp(username, email, password) {
    /* Sign-ups are closed. Accounts are made by hand and the details handed
       over, so there is no form for this any more and nothing on the site
       calls it. It is left whole rather than deleted because opening it again
       is one flag in access-config.js, and because the browser is not where
       this is really decided: turn "Allow new users to sign up" off in the
       Supabase dashboard as well, or the endpoint stays open whatever this
       file says. */
    if (window.ACCESS_SIGNUP_OPEN !== true)
      return { ok: false, error: 'New accounts are made by Sithara. Ask for a username and a password.' };
    username = String(username || '').trim();
    email = String(email || '').trim();
    if (!username) return { ok: false, error: 'Pick a username - that is what you will sign in with.' };
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username))
      return { ok: false, error: 'A username is 3 to 32 letters, numbers, dots, dashes or underscores.' };
    if (!email || email.indexOf('@') < 0) return { ok: false, error: 'An email address, please - it is the only way to get a password reset.' };
    if (!password) return { ok: false, error: 'A password, please.' };
    if (String(password).length < 6) return { ok: false, error: 'Use a password of at least six characters.' };
    if (!remote()) return { ok: false, error:
      'Signing up is not available here. Accounts have to be added by hand with #adduser.' };

    email = email.toLowerCase();
    var allow = window.ACCESS_SIGNUP;
    if (Array.isArray(allow) && !allow.some(function (a) {
          a = String(a).toLowerCase();
          return a.charAt(0) === '@' ? email.slice(-a.length) === a : email === a;
        }))
      return { ok: false, error: 'That address is not on the list of people who may sign up.' };

    try {
      var out = await window.DB.signUp(email, password, { username: username });
      if (out && out.session) { keep(username, email); return { ok: true, user: username }; }
      /* No session back means the address has to be confirmed first. Said
         without naming what is doing the asking - nobody filing an ESN needs
         to know the machinery, and that was the whole point of the gate. */
      return { ok: false, pending: true, error:
        'Account made. Open the email sent to ' + email + ' to confirm it, then sign in.' };
    } catch (e) { return { ok: false, error: tidy(e.message) }; }
  }

  /* Changing your own name. The session carries the display name, so it is
     rewritten here too - otherwise the chip would keep saying the old one
     until the seven days ran out. */
  async function rename(name) {
    name = String(name || '').trim();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(name))
      return { ok: false, error: 'A name is 3 to 32 letters, numbers, dots, dashes or underscores.' };
    if (!remote()) return { ok: false, error: 'Not connected just now. Try again in a moment.' };
    var s = session();
    if (!s) return { ok: false, error: 'Sign in first.' };
    if (String(s.user) === name) return { ok: true, user: name, unchanged: true };
    try {
      await window.DB.setUsername(name);
      /* the role travels with the session, so a rename must not drop it */
      write({ user: name, email: s.email || '', epoch: EPOCH, since: s.since, until: s.until,
              role: s.role, roleKnown: s.roleKnown });
      applyOwner();
      return { ok: true, user: name };
    } catch (e) { return { ok: false, error: tidy(e.message) }; }
  }

  /* Pull the name and the role from the server, for a session made before the
     profile was renamed on another device - or before the owner granted it a
     role. The role especially: being made staff should reach the person on
     their next page load, not seven days later when their session runs out. */
  async function refresh() {
    var s = session();
    if (!s || !remote()) return null;
    try {
      var p = await window.DB.myProfile();
      if (!p) return null;
      var role = ('role' in p) ? (p.role || null) : undefined;
      var newName = !!(p.username && p.username !== s.user);
      var newRole = role !== undefined && (!s.roleKnown || s.role !== role);
      if (!newName && !newRole) return null;
      var rec = { user: p.username || s.user, email: p.email || s.email || '',
                  epoch: EPOCH, since: s.since, until: s.until };
      if (role !== undefined)   { rec.role = role;   rec.roleKnown = true; }
      else if (s.roleKnown)     { rec.role = s.role; rec.roleKnown = true; }
      write(rec);
      applyOwner();
      return newName ? p.username : null;
    } catch (e) {}
    return null;
  }

  /* Two sessions sit behind these pages: this one, which lasts seven days in
     localStorage, and the database's own, which is shorter and renews itself
     from a refresh token. They can come apart - and when they do the page
     opens as normal while every query quietly returns nothing, because to the
     database there is nobody there. That is indistinguishable from an empty
     database, and it is how a record filed on one laptop looks missing on
     another. So the gate checks the far end too, and says so. */
  async function verifyRemote() {
    if (!session() || !remote()) return true;
    var live = null;
    try { live = await window.DB.session(); } catch (e) { return true; }  // offline is not expired
    if (live) return true;
    banner();
    return false;
  }

  function banner() {
    if (document.getElementById('acc-stale')) return;
    var run = function () {
      if (document.getElementById('acc-stale')) return;
      var d = document.createElement('div');
      d.id = 'acc-stale';
      d.setAttribute('role', 'alert');
      d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:200;padding:11px 16px;' +
        'background:#8c2f2f;color:#fff;font:600 13.5px/1.5 system-ui,sans-serif;' +
        'display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap;' +
        'box-shadow:0 2px 14px rgba(0,0,0,.35)';
      d.innerHTML = '<span>Your sign-in has expired here, so saved data cannot be read. ' +
        'Nothing has been lost.</span>';
      var b = document.createElement('button');
      b.textContent = 'Sign in again';
      b.style.cssText = 'border:1px solid rgba(255,255,255,.6);background:transparent;color:#fff;' +
        'border-radius:8px;padding:5px 13px;font:inherit;cursor:pointer';
      b.onclick = signOut;
      d.appendChild(b);
      document.body.appendChild(d);
    };
    if (document.body) run(); else addEventListener('DOMContentLoaded', run);
  }

  function signOut() {
    clear();
    try { if (window.DB && window.DB.signOut) window.DB.signOut(); } catch (e) {}
    location.reload();
  }

  /* -------------------------------------------------- adding a person ---- */

  async function makeUserLine(user, password) {
    var salt = randomSalt(), iter = 210000;
    var hash = await derive(password, salt, iter);
    return "  { user:'" + String(user).trim().toLowerCase().replace(/'/g, "\\'") +
           "', salt:'" + salt + "', hash:'" + hash + "', iter:" + iter + " },";
  }

  async function handleHash() {
    var h = (location.hash || '').toLowerCase();
    if (h === '#adduser') {
      history.replaceState(null, '', location.pathname + location.search);
      var u = prompt('Username for the new person:');
      if (!u) return;
      var p = prompt('Password for ' + u + ':\n\nIt is turned into a salted hash here and now. The password itself is never stored or sent.');
      if (!p) return;
      var line = await makeUserLine(u, p);
      prompt('Paste this line into window.ACCESS_USERS in tools/_lib/access-config.js, then commit:', line);
      return;
    }
    if (h === '#signout') { history.replaceState(null, '', location.pathname + location.search); signOut(); }
  }
  addEventListener('hashchange', handleHash);

  /* -------------------------------------------------------- the gate ---- */

  var CSS = [
    '.acc-gate{position:fixed;inset:0;z-index:99998;display:grid;place-items:center;padding:22px;',
    '  background:radial-gradient(ellipse at 50% 0%,#241318,#120b0e 70%);',
    '  font-family:"Hanken Grotesk",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#f7edf0;}',
    '.acc-card{width:100%;max-width:372px;background:rgba(43,23,30,.55);backdrop-filter:blur(22px) saturate(1.3);',
    '  border:1px solid rgba(255,255,255,.12);border-radius:18px;padding:26px 24px 22px;',
    '  box-shadow:0 26px 70px rgba(0,0,0,.6);animation:accIn .34s cubic-bezier(.22,.7,.24,1);}',
    '@keyframes accIn{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}',
    '.acc-logo{width:34px;height:34px;border-radius:50%;background:linear-gradient(150deg,#d15873,#87213c);',
    '  display:flex;align-items:center;justify-content:center;gap:2.6px;margin-bottom:16px;}',
    '.acc-logo i{width:3px;border-radius:2px;background:#170d10;display:block;}',
    '.acc-card h1{font-size:20px;font-weight:700;margin:0 0 5px;letter-spacing:-.01em;}',
    '.acc-card p{margin:0 0 18px;font-size:13.5px;line-height:1.55;color:#c19da8;}',
    '.acc-card label{display:block;font-family:"Space Mono",monospace;font-size:10px;letter-spacing:.14em;',
    '  text-transform:uppercase;color:#8d6a75;margin:0 0 5px;}',
    '.acc-card input{width:100%;box-sizing:border-box;background:rgba(23,13,16,.6);color:#f7edf0;',
    '  border:1px solid #412730;border-radius:10px;padding:11px 12px;font-size:14.5px;font-family:inherit;',
    '  outline:none;margin-bottom:13px;transition:border-color .16s ease;}',
    '.acc-card input:focus{border-color:#b03a56;}',
    '.acc-go{width:100%;background:#b03a56;color:#fff;border:none;border-radius:10px;padding:12px;',
    '  font-family:inherit;font-size:14.5px;font-weight:700;cursor:pointer;transition:background .16s ease;}',
    '.acc-go:hover{background:#d15873;} .acc-go:disabled{opacity:.55;cursor:default;}',
    '.acc-pw{position:relative;}',
    '.acc-pw input{padding-right:46px;}',
    '.acc-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);margin-top:-6px;',
    '  background:none;border:none;padding:7px;cursor:pointer;color:#8d6a75;line-height:0;border-radius:8px;',
    '  transition:color .15s ease;}',
    '.acc-eye svg{width:19px;height:19px;display:block;}',
    '.acc-eye:hover{color:#f7edf0;}',
    '.acc-eye:focus-visible{outline:2px solid #b03a56;outline-offset:1px;}',
    '.acc-err{color:#e2607a;font-size:13px;margin:0 0 12px;min-height:1em;line-height:1.5;}',
    '.acc-err.ok{color:#7fdc8a;}',
    '.acc-card code{font-family:"Space Mono",ui-monospace,monospace;font-size:12.5px;color:#f7edf0;}',
    '.acc-foot{margin:16px 0 0;font-size:12px;color:#8d6a75;text-align:center;}',
    '.acc-foot a{color:#c19da8;}'
  ].join('\n');

  /* An eye that is open when the password is hidden and struck through when it
     is showing - the icon says what pressing it will do, which is the way round
     people read it. */
  var EYE_SHOW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">' +
    '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/></svg>';
  var EYE_HIDE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">' +
    '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>' +
    '<path d="M3.5 3.5l17 17"/></svg>';

  function gateMarkup(title, note) {
    return '<div class="acc-card" role="dialog" aria-label="Sign in">' +
      '<div class="acc-logo"><i style="height:8px"></i><i style="height:14px"></i><i style="height:10px"></i><i style="height:15px"></i></div>' +
      /* One way in and no choice to make. There is no sign-up: a segmented
         control with one segment is a decoration, and a second tab that only
         ever refuses is worse than no tab. */
      '<p id="accNote">' + note + '</p>' +
      '<form id="accForm" autocomplete="on">' +
        '<label for="accUser">Username</label>' +
        '<input id="accUser" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>' +
        '<label for="accPass">Password</label>' +
        '<div class="acc-pw">' +
          '<input id="accPass" name="password" type="password" autocomplete="current-password" required>' +
          '<button type="button" class="acc-eye" id="accEye" aria-label="Show password" title="Show password">' +
            EYE_SHOW + '</button>' +
        '</div>' +
        '<p class="acc-err" id="accErr"></p>' +
        '<button class="acc-go" type="submit" id="accGo">Sign in</button>' +
      '</form>' +
    '</div>';
  }

  /* Put the gate over a tool page and keep it there until someone signs in.

     opts.owner marks a tool as the owner's own. Somebody already signed in is
     not asked to sign in again - they are told plainly that this one is not
     theirs, with the way back, because a sign-in form they cannot get past is
     a puzzle rather than an answer. */
  /* These scripts run in the head, so document.body is very often not there
     yet when a gate wants to go up. Appending to it then throws, and every
     caller wraps guard in a try/catch so the page must never be left showing
     - which is precisely what happened: the gate failed silently and the tool
     stayed open. It only ever worked because a real Supabase round trip took
     long enough for the body to arrive first.

     onMounted is called once the gate is genuinely in the document, so the
     caller knows when it is safe to let the page be seen. */
  function mount(el, onMounted) {
    var put = function () {
      document.body.appendChild(el);
      if (onMounted) onMounted();
    };
    if (document.body) put();
    else addEventListener('DOMContentLoaded', put, { once: true });
  }

  function guard(opts, onMounted) {
    opts = opts || {};
    if (opts.owner ? isOwner() : signedIn()) return true;

    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var g = document.createElement('div');
    g.className = 'acc-gate';

    if (opts.owner && signedIn()) {
      g.innerHTML = '<div class="acc-card" role="dialog" aria-label="Not yours">' +
        '<div class="acc-logo"><i style="height:8px"></i><i style="height:14px"></i>' +
          '<i style="height:10px"></i><i style="height:15px"></i></div>' +
        '<h1 style="margin-bottom:6px">Not this one</h1>' +
        '<p>This tool is Sithara\'s own. Everything else is open to you - ' +
          'you are signed in as <b>' + esc(currentUser()) + '</b>.</p>' +
        '<a class="acc-go" href="../../" style="display:block;text-align:center;text-decoration:none">' +
          'Back to the tools</a></div>';
      mount(g, onMounted);
      document.documentElement.style.overflow = 'hidden';
      return false;
    }

    g.innerHTML = gateMarkup(opts.title || 'Sign in', opts.note || (remote()
      ? 'These tools are not public. Sign in to open them.<br>No account? Ask Sithara – they are made by hand.'
      : (USERS.length === 0
          ? 'No accounts exist yet, and Supabase is not configured to make them. Add <code>#adduser</code> to the end of this address to write the first one by hand.'
          : 'These tools are not public. Sign in to open them.')));
    mount(g, onMounted);
    document.documentElement.style.overflow = 'hidden';
    wire(g, function () { location.reload(); });
    return false;
  }
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g,
      function (c) { return ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' })[c]; });
  };

  function wire(root, onDone) {
    var form = root.querySelector('#accForm'),
        err  = root.querySelector('#accErr'),
        go   = root.querySelector('#accGo'),
        pass = root.querySelector('#accPass'),
        note = root.querySelector('#accNote');

    /* Show the password. Worth having on a phone, where a mistyped character
       is invisible and the only clue is being refused. */
    var eye = root.querySelector('#accEye');
    if (eye) eye.onclick = function () {
      var showing = pass.type === 'text';
      pass.type = showing ? 'password' : 'text';
      eye.innerHTML = showing ? EYE_SHOW : EYE_HIDE;
      eye.title = eye.setAttribute('aria-label', showing ? 'Show password' : 'Hide password') ||
                  (showing ? 'Show password' : 'Hide password');
      pass.focus();
      /* keep the caret at the end rather than sending it back to the start */
      var v = pass.value; pass.value = ''; pass.value = v;
    };

    setTimeout(function () { var u = root.querySelector('#accUser'); if (u) u.focus(); }, 60);

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      err.textContent = ''; err.className = 'acc-err';
      go.disabled = true; go.textContent = 'Checking…';
      var id = root.querySelector('#accUser').value;
      var r = await signIn(id, pass.value);
      if (r.ok) { onDone(); return; }
      go.disabled = false; go.textContent = 'Sign in';
      err.textContent = r.error;
      pass.value = '';
      pass.focus();
    });
  }

  /* Once you are in, the page should say so and offer the way out. Every tool
     header is built the same way - a .hdr with a theme button at the end - so
     the chip goes in beside it rather than being pasted into seven files. The
     site has its own, in the nav.

     Not called on the site: it renders its own and this would be a second one. */
  /* The same account control the site's own header carries: the mark of the
     account you are on, tilted, with a green dot and the name on a half-round
     pill hung off the back of it, opening who you are, who else you could be,
     and the way out. Written once here rather than fifteen times, so a tool
     cannot drift away from it.

     34px, which is exactly the size of the logo at the other end of the same
     bar. The bar is a FIXED height - 66, or 60 under 760px - with 14px of
     padding, so there are 38px to work in and nothing in the row is allowed
     to change the bar. A 34px box rotated six degrees paints 37.4 wide, which
     is the most that fits.

     Colours: the gradients carry meaning - they say which of the four
     accounts you are on, matching the tiles on the front door - so they are
     fixed. Everything round them is the tool's own theme, because the menu
     has to sit on fifteen skins, light ones included. */
  /* ------------------------------------------------------------ the theme

     One setting for the whole suite, read and written here so the account
     menu can offer it on every page. A tool that has its own button keeps
     working: its key is updated too, so it does not undo this on its next
     load. Keys that do not already exist are left alone. */
  var THEME_KEY = 'em-theme';
  /* THE SUITE OPENS LIGHT. It used to open dark, or follow the operating
     system, which meant the same tool greeted two people differently and
     neither had asked for it. Light is the default now, in here and in each
     tool's own startup - the toggle still works and a choice still sticks. */
  var THEME_DEFAULT = 'light';
  function themeNow() {
    var d = document.documentElement.dataset.theme;
    if (d) return d;
    try { return localStorage.getItem(THEME_KEY) || THEME_DEFAULT; }
    catch (e) { return THEME_DEFAULT; }
  }
  function setTheme(t) {
    t = t === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem(THEME_KEY, t);
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        /* _theme as well as .theme: six tools key on office_tool_theme, which
           the old pattern did not match, so the account menu's switch quietly
           did not reach them and they went back on their next load. */
        if (k && k !== THEME_KEY && /\.theme$|_theme$/.test(k)) localStorage.setItem(k, t);
      }
    } catch (e) {}
    /* tools draw their own button off this */
    try { window.dispatchEvent(new CustomEvent('em:theme', { detail: t })); } catch (e) {}
  }
  /* Apply the stored choice on the way in, but never over a page that has
     already decided - a tool's own paintTheme may have run first, and the two
     agree from the next toggle onwards.

     ONE-TIME RESET. Changing the default is not enough on its own: anyone who
     has already opened a tool has 'dark' in storage, written by the old
     default rather than chosen, and nothing distinguishes the two. So the
     stored theme is cleared ONCE - across every key shape the tools use,
     em-theme, *.theme and *_theme - and from then on a choice is a choice.
     The flag means this happens exactly once per browser, never again. */
  /* ------------------------------------------------------------ animation

     The rain and the lightning were What To Do's own controls, sitting in its
     header where only that tool could reach them. They are a preference about
     motion, not about today's tasks, so they belong in the one control that is
     on every page - the same argument that moved the theme button here.

     Shared keys, so a second tool that grows an ambient scene reads the choice
     already made rather than starting its own. A tool listens for em:anim.

     The old per-tool keys are ADOPTED, not ignored: somebody who turned the
     rain down to light keeps light instead of being quietly reset to medium
     the first time this runs. */
  var ANIM_KEY = 'em-anim', ANIM_LIT_KEY = 'em-anim-lightning';
  var ANIM_STEPS = ['off', 'light', 'medium', 'heavy'];

  function animNow() {
    try {
      var v = localStorage.getItem(ANIM_KEY);
      if (v && ANIM_STEPS.indexOf(v) >= 0) return v;
      var old = localStorage.getItem('whattodo_rain');
      if (old && ANIM_STEPS.indexOf(old) >= 0) { localStorage.setItem(ANIM_KEY, old); return old; }
    } catch (e) {}
    return 'medium';
  }
  function animLightning() {
    try {
      var v = localStorage.getItem(ANIM_LIT_KEY);
      if (v !== null) return v !== '0';
      var old = localStorage.getItem('whattodo_lightning');
      if (old !== null) { localStorage.setItem(ANIM_LIT_KEY, old); return old !== '0'; }
    } catch (e) {}
    return true;
  }
  function fireAnim() {
    try {
      window.dispatchEvent(new CustomEvent('em:anim', {
        detail: { level: animNow(), lightning: animLightning() }
      }));
    } catch (e) {}
  }
  function setAnim(v) {
    if (ANIM_STEPS.indexOf(v) < 0) return;
    try { localStorage.setItem(ANIM_KEY, v); } catch (e) {}
    fireAnim();
  }
  function setAnimLightning(on) {
    try { localStorage.setItem(ANIM_LIT_KEY, on ? '1' : '0'); } catch (e) {}
    fireAnim();
  }

  /* ---- and it has to arrive without a refresh ----

     The setting is changed on the Owner page while the tool is open in
     another tab. fireAnim() only reaches its own document, so on its own it
     would leave the tool raining at the old strength until somebody
     reloaded it - a setting that has been changed and has not taken.

     The storage event is the one thing that crosses documents on an origin.
     It fires in every OTHER tab, never in the one that wrote, which suits
     exactly: the Owner page redraws itself from its own click, and every
     open tool hears this and re-applies. Any page that loads access.js gets
     it, so a tool only has to listen for em:anim and knows nothing about
     where the change came from.

     e.key is null when localStorage is cleared wholesale; re-reading then
     is right, because the setting has just gone back to its default. */
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('storage', function (e) {
      if (!e) return;
      if (e.key === ANIM_KEY || e.key === ANIM_LIT_KEY || e.key === null) fireAnim();
    });
  }

  var THEME_RESET = 'em-theme-default-light';
  (function () {
    var done = true;
    try { done = !!localStorage.getItem(THEME_RESET); } catch (e) {}
    if (!done) {
      try {
        localStorage.setItem(THEME_RESET, '1');
        for (var i = localStorage.length - 1; i >= 0; i--) {
          var k = localStorage.key(i);
          if (k && (k === THEME_KEY || /\.theme$|_theme$/.test(k))) localStorage.removeItem(k);
        }
      } catch (e) {}
      document.documentElement.dataset.theme = THEME_DEFAULT;
      return;
    }
    if (document.documentElement.dataset.theme) return;
    var t = null;
    try { t = localStorage.getItem(THEME_KEY); } catch (e) {}
    document.documentElement.dataset.theme = t || THEME_DEFAULT;
  })();

  var CHIP_CSS = [
    '.acc-chip{position:relative;display:inline-flex;align-items:center;flex-shrink:0;',
    '  --a1:#d0587a;--a2:#8e2344;--ap1:#521323;--ap2:#6d1a2e;--cc:#c4526d;}',
    '.acc-chip[data-role="admin"]{--a1:#8576f2;--a2:#5a3fc8;--ap1:#241a44;--ap2:#39268c;--cc:#3a2a55}',
    '.acc-chip[data-role="staff"]{--a1:#3bbcc8;--a2:#1a7f8c;--ap1:#10343a;--ap2:#17616b;--cc:#1f4a4f}',
    '.acc-chip[data-role="guest"]{--a1:#3a2328;--a2:#28151a;--ap1:#241519;--ap2:#352025;--cc:#3a2328}',
    '.acc-face{all:unset;cursor:pointer;display:flex;align-items:center}',
    /* THE SAME GEOMETRY AS THE FRONT OF THE SITE, to the pixel. This used to
       be a point smaller in every dimension - 34 against 36, 13px against 14,
       one less pixel of padding each side - which is not a design, it is two
       people measuring the same thing on different days. The same control in
       two sizes reads as two controls. Both headers are 66px, so 36 fits. */
    '.acc-av{position:relative;z-index:1;width:36px;height:36px;flex:none;border-radius:31%;',
    '  background:linear-gradient(160deg,var(--a1),var(--a2));',
    '  display:flex;align-items:center;justify-content:center;gap:7.1%;',
    '  box-shadow:0 8px 20px rgba(0,0,0,.45);transform:rotate(-6deg);',
    '  transition:transform .35s cubic-bezier(.3,1.6,.5,1)}',
    '.acc-chip.open .acc-av{transform:rotate(4deg) scale(1.06)}',
    '.acc-face:focus-visible .acc-av{box-shadow:0 0 0 2px var(--bg,#120a0d),0 0 0 4px rgba(247,237,240,.85)}',
    '.acc-av i{display:block;width:8.33%;border-radius:999px;background:#1c070d}',
    '.acc-av i:nth-child(1){height:19.05%} .acc-av i:nth-child(2){height:40.48%}',
    '.acc-av i:nth-child(3){height:28.57%} .acc-av i:nth-child(4){height:50%}',
    '.acc-chip[data-role="guest"] .acc-av i{background:#7a6662}',
    '.acc-dot{position:absolute;right:-3px;bottom:-3px;width:9px;height:9px;border-radius:50%;',
    '  background:#4ade80;box-shadow:0 0 0 2px var(--bg,#120a0d)}',
    '.acc-pill{display:flex;align-items:center;gap:11px;margin-left:-13px;',
    '  padding:8px 15px 8px 23px;border-radius:0 99px 99px 0;',
    '  background:linear-gradient(90deg,var(--ap1),var(--ap2))}',
    /* Longhands, not the `font` shorthand. It used to say
         font:600 11.5px/1 inherit
       and `inherit` is not a legal family name inside that shorthand, so the
       whole declaration was invalid and thrown away - on every tool, since
       it was written. The button then fell to whatever else reached it: the
       browser's own 13.3px on fourteen tools, and on Austin SWAP, which sets
       button{font:inherit}, the body's 15px/1.5 - which is the 4.5px that
       made that one header 70.5 instead of 66.
       Written out, it applies, it is the size it was meant to be, and no
       page's button rule can reach past it again. */
    /* line-height 1.2, not 1. The site leaves this at `normal`, which for
       Space Mono is about 1.2, so pinning it at 1 made the tools' name box
       two pixels shorter than the site's and the whole pill with it - the
       "small size change" that survived matching every other dimension.
       It is still written out rather than inherited, because a tool whose
       body sets 1.5 would push the pill past the 66px header, which is the
       bug this file already carries a comment about. Both ends now say 1.2,
       so neither can drift from the other. */
    '.acc-who{font-family:"Space Mono",ui-monospace,monospace;font-weight:400;font-size:14px;',
    '  line-height:1.2;color:#f7f1e8;max-width:14ch;overflow:hidden;text-overflow:ellipsis;',
    '  white-space:nowrap}',
    '.acc-caret{font-size:11px;line-height:1.2;color:#e6bdc4;display:inline-block;',
    '  transition:transform .25s ease}',
    '.acc-chip.open .acc-caret{transform:rotate(180deg)}',
    /* Fixed, measured off the pill - and hung on the BODY rather than inside
       the chip. position:fixed escapes an ancestor's overflow but not its
       stacking context, and header.hdr is position:sticky, which makes one.
       Inside it the z-index below counts only against the header's own
       children, so Site Access and Site Data - which both have a toolbar
       stacked above the bar - drew straight over the open menu. On the body
       it is in the root context and the z-index means what it says. */
    '.acc-menu{position:fixed;width:248px;border-radius:14px;z-index:2147483000;',
    '  background:var(--card,#24090f);color:var(--text,#f7f1e8);',
    '  box-shadow:inset 0 0 0 1px var(--line3,rgba(196,82,109,.25)),0 20px 40px rgba(0,0,0,.5);',
    '  padding:8px;display:grid;gap:2px;opacity:0;transform:translateY(-8px);',
    '  pointer-events:none;transition:opacity .2s ease,transform .25s cubic-bezier(.2,.8,.2,1)}',
    /* on the menu itself, not ".acc-chip.open .acc-menu" - it is no longer a
       descendant of the chip */
    '.acc-menu.open{opacity:1;transform:none;pointer-events:auto}',
    '.acc-head{display:flex;gap:10px;align-items:center;padding:8px 10px 10px;',
    '  border-bottom:1px solid var(--line,rgba(168,152,134,.15));margin-bottom:4px;',
    '  font-family:"Space Mono",ui-monospace,monospace;font-size:10px;letter-spacing:.2em;',
    '  color:var(--muted,#a89886)}',
    '.acc-head b{width:8px;height:8px;border-radius:50%;background:#4ade80;flex:none}',
    '.acc-lbl{padding:6px 10px;font-family:"Space Mono",ui-monospace,monospace;font-size:10px;',
    '  letter-spacing:.24em;color:var(--muted,#a89886)}',
    '.acc-row{all:unset;cursor:pointer;display:flex;gap:12px;align-items:center;padding:8px 10px;',
    '  border-radius:10px;color:var(--text,#f7f1e8);font-family:inherit;font-size:13.5px;line-height:1.2}',
    '.acc-row:hover,.acc-row:focus-visible{background:var(--line,rgba(196,82,109,.14))}',
    /* named, not "the span in the row": a bare descendant selector would also
       paint the name beside the chip */
    /* the appearance row: a swatch of the mode it switches TO, the label, and
       the switch pushed to the far edge where a setting belongs */
    '.acc-sep{border:0;border-top:1px solid #3a2730;margin:7px 10px}',
    '.acc-theme{justify-content:flex-start}',
    '.acc-theme .acc-tsw{background:linear-gradient(160deg,#fbf3e8,#ded0bd);',
    '  box-shadow:inset 0 0 0 1px rgba(168,152,134,.28)}',
    '.acc-tog{margin-left:auto;width:38px;height:21px;border-radius:999px;flex:none;',
    '  background:#3a2730;position:relative;transition:background .18s ease}',
    '.acc-tog i{position:absolute;top:3px;left:3px;width:15px;height:15px;border-radius:50%;',
    '  background:#f7f1e8;transition:transform .18s ease}',
    '.acc-theme.on .acc-tog{background:#c4526d}',
    '.acc-theme.on .acc-tog i{transform:translateX(17px)}',
    /* The .acc-seg and .acc-sw rules that were here styled the animation
       controls. Those moved to the Owner page, which has its own styling,
       so the rules went with them rather than sitting here unused. */
    '@media (prefers-reduced-motion:reduce){.acc-tog,.acc-tog i{transition:none}}',
    '.acc-swatch{width:26px;height:26px;border-radius:8px;flex:none;',
    '  background:linear-gradient(160deg,var(--r1),var(--r2))}',
    '.acc-foot{border-top:1px solid var(--line,rgba(168,152,134,.15));margin-top:4px;padding-top:4px}',
    '.acc-out{all:unset;cursor:pointer;display:block;box-sizing:border-box;width:100%;padding:10px;',
    '  border-radius:10px;color:#d18f9c;font-family:inherit;font-size:13.5px;line-height:1.2}',
    '.acc-out:hover,.acc-out:focus-visible{background:var(--line,rgba(196,82,109,.14))}',
    '@media (max-width:560px){.acc-who{display:none}',
    '  .acc-pill{padding:7px 12px 7px 19px}}',
    '@media (prefers-reduced-motion:reduce){',
    '  .acc-av,.acc-caret,.acc-menu{transition:none !important}}'
  ].join('\n');

  var ROLES = [
    ['owner', 'Sithara', '#d0587a', '#8e2344'],
    ['admin', 'Admin',   '#8576f2', '#5a3fc8'],
    ['staff', 'Tooway',  '#3bbcc8', '#1a7f8c'],
    ['guest', 'Guest',   '#3a2328', '#28151a']
  ];

  function chip() {
    if (document.getElementById('__accChip')) return;
    if (document.querySelector('x-dc')) return;            // the site does its own
    var who = currentUser();
    if (!who) return;
    var st = document.createElement('style'); st.textContent = CHIP_CSS; document.head.appendChild(st);

    var role = isOwner() ? 'owner' : (myRole() || 'guest');
    var left = daysLeft();
    var el = function (tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; };

    var c = el('span', 'acc-chip');
    c.id = '__accChip';
    c.setAttribute('data-role', role);

    var face = el('button', 'acc-face'); face.type = 'button';
    face.title = 'Signed in as ' + who +
      (left != null ? ' · ' + left + ' day' + (left === 1 ? '' : 's') + ' left' : '');
    face.setAttribute('aria-haspopup', 'menu');
    face.setAttribute('aria-expanded', 'false');

    var av = el('span', 'acc-av');
    for (var i = 0; i < 4; i++) av.appendChild(el('i'));
    av.appendChild(el('b', 'acc-dot'));
    var pill = el('span', 'acc-pill');
    var nm = el('span', 'acc-who'); nm.textContent = who;
    var car = el('span', 'acc-caret'); car.textContent = '▾'; car.setAttribute('aria-hidden', 'true');
    pill.appendChild(nm); pill.appendChild(car);
    face.appendChild(av); face.appendChild(pill);

    var menu = el('div', 'acc-menu'); menu.setAttribute('role', 'menu');
    var head = el('div', 'acc-head');
    head.appendChild(el('b'));
    var mine = null;
    ROLES.forEach(function (r) { if (r[0] === role) mine = r; });
    head.appendChild(document.createTextNode(((mine ? mine[1] : who) + ' · ' + role).toUpperCase()));
    menu.appendChild(head);

    var lbl = el('span', 'acc-lbl'); lbl.textContent = 'Switch to';
    menu.appendChild(lbl);
    /* The three you are not. A tool cannot swap an account in place - what a
       person may open is decided by the account they hold - so this signs out
       and goes to the front door, where being asked is the whole point. The
       card they were heading for is lit when they get there. */
    ROLES.forEach(function (r) {
      if (r[0] === role) return;
      var b = el('button', 'acc-row'); b.type = 'button'; b.setAttribute('role', 'menuitem');
      var sw = el('span', 'acc-swatch');
      sw.style.setProperty('--r1', r[2]); sw.style.setProperty('--r2', r[3]);
      if (r[0] === 'guest') sw.style.boxShadow = 'inset 0 0 0 1px rgba(168,152,134,.2)';
      b.appendChild(sw); b.appendChild(document.createTextNode(r[1]));
      b.onclick = function () {
        close();
        try { sessionStorage.setItem('em-gate-want', r[0]); } catch (e) {}
        try { signOut(); } catch (e) {}
        setTimeout(function () { location.assign('/'); }, 120);
      };
      menu.appendChild(b);
    });

    /* ---- dark or light, from the account rather than from each tool ----

       Every tool that has a theme grew its own button and its own storage key,
       so the setting was per-tool: dark in one and light in the next. This is
       one switch in the one control that is on every page.

       It writes em-theme AND every per-tool key already in localStorage, so a
       tool with its own button stays in step instead of overriding this on its
       next load. Only keys that already exist are touched - nothing is
       invented for a tool that has no theme. */
    /* A SWITCH, named for what turning it on does. It read "Dark" with a
       swatch beside it, which states the current mode and leaves you to work
       out that pressing it changes that - a label for a state, on a control
       that is an action. "Light mode" with a switch says what it will do, and
       the switch says which way it is set. Divided off above, because it is
       not one of the accounts listed under Switch to. */
    menu.appendChild(el('hr', 'acc-sep'));
    var trow = el('button', 'acc-row acc-theme'); trow.type = 'button';
    trow.setAttribute('role', 'menuitemcheckbox');
    var tsw = el('span', 'acc-swatch acc-tsw');
    trow.appendChild(tsw);
    trow.appendChild(document.createTextNode('Light mode'));
    var tog = el('span', 'acc-tog');
    tog.appendChild(el('i'));
    trow.appendChild(tog);
    function drawTheme() {
      var light = themeNow() === 'light';
      trow.setAttribute('aria-checked', light ? 'true' : 'false');
      trow.classList.toggle('on', light);
    }
    trow.onclick = function () { setTheme(themeNow() === 'light' ? 'dark' : 'light'); drawTheme(); };
    drawTheme();
    menu.appendChild(trow);

    /* The animation controls were here for a day and are not any more. One
       setting in two places is two places to look and two to keep in step;
       the Owner page is the one that says it is for settings, and this menu
       is a thing you open on the way to somewhere else. The storage lives
       on below - what moved is the UI, not the setting. */

    var foot = el('div', 'acc-foot');
    var out = el('button', 'acc-out'); out.type = 'button'; out.setAttribute('role', 'menuitem');
    out.textContent = 'Sign out';
    out.onclick = function () { close(); signOut(); };
    foot.appendChild(out); menu.appendChild(foot);

    c.appendChild(face);
    document.body.appendChild(menu);           /* see the note on .acc-menu */

    /* Measured off the pill and placed against the window. Flipped above when
       there is not room below, which is what the corner fallback needs. */
    function place() {
      var r = face.getBoundingClientRect(), W = 248;
      menu.style.left = Math.round(Math.min(Math.max(8, r.right - W), innerWidth - W - 8)) + 'px';
      var h = menu.offsetHeight || 240;
      if (innerHeight - r.bottom > h + 16) { menu.style.top = Math.round(r.bottom + 10) + 'px'; menu.style.bottom = ''; }
      else { menu.style.bottom = Math.round(innerHeight - r.top + 10) + 'px'; menu.style.top = ''; }
    }
    function open() {
      c.classList.add('open'); menu.classList.add('open');
      face.setAttribute('aria-expanded', 'true'); place();
    }
    function close() {
      c.classList.remove('open'); menu.classList.remove('open');
      face.setAttribute('aria-expanded', 'false');
    }
    face.onclick = function (e) { e.stopPropagation(); if (c.classList.contains('open')) close(); else open(); };
    document.addEventListener('pointerdown', function (e) {
      if (!c.classList.contains('open')) return;
      /* the menu is on the body now, so "inside the chip" is no longer the
         whole of "inside this control" */
      if (e.target && e.target.closest &&
          (e.target.closest('#__accChip') || e.target.closest('.acc-menu'))) return;
      close();
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && c.classList.contains('open')) close();
    });
    addEventListener('resize', function () { if (c.classList.contains('open')) place(); });

    /* Where it goes: LAST in the header row, hard right, which is where the
       account sits on the front of the site. It used to go in BEFORE the
       theme button, so on every tool that has one the account landed to the
       left of it and the same control was in a different place depending on
       which page you were on. One position everywhere - a person should not
       have to look for it.

       Still NOT into a header that is still empty: several tools build their
       bar after this runs, and appending to an empty one puts the account at
       the far LEFT, with the tool's own logo and title landing to the right
       of it a moment later. */
    function anchor() {
      var hdr = document.querySelector('header.hdr') || document.querySelector('.hdr');
      if (!hdr) return null;
      if (!hdr.children.length) return null;                /* not built yet */
      /* the deepest row that already holds the header's controls, so the
         account joins them rather than sitting outside their flex box */
      var t = hdr.querySelector('.theme');
      if (t && t.parentNode && t.parentNode !== hdr) return { parent: t.parentNode, before: null };
      return { parent: hdr, before: null };
    }
    function put() {
      var a = anchor();
      if (!a) return false;
      c.style.cssText = '';
      a.parent.insertBefore(c, a.before);
      return true;
    }

    if (!put()) {
      /* the corner, so it is reachable meanwhile rather than absent */
      c.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9999';
      document.body.appendChild(c);
    }

    /* And a watch that is never switched off, for two different headers.
       Attendance writes its bar with $('hdr').innerHTML = ... on every render,
       which throws this away each time - it was missing there completely, not
       misplaced. Others build the bar after this runs, so there is nothing to
       sit in yet. One rule covers both: if the account is no longer in the
       document, put it back wherever the bar is now.

       Re-entry is not a risk - putting it back is itself a mutation, but by
       then it IS in the document, so the next pass does nothing. */
    if (window.MutationObserver) {
      var root = document.querySelector('header.hdr') || document.querySelector('.hdr');
      var again = new MutationObserver(function () {
        if (!document.contains(c)) put();
      });
      again.observe(document.body, { childList: true, subtree: true });
      if (root && !document.body.contains(root)) again.observe(root, { childList: true });
    }
  }
  function showChip() {
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', chip, { once: true });
    else chip();
  }

  /* One line at the top of a tool page. The document is held back until we
     know, so a tool never flashes its contents on the way to asking who you
     are - and it is released again on any failure, because a gate that breaks
     must not take the page down with it. */
  /* ---- what the team can reach ----

     Every tool and the journal has a switch on the Owner page. One meaning
     throughout: thrown open, anyone signed in can use it; left shut, it is the
     owner's. The answer lives on the server, so a switch thrown on the phone
     applies on everybody's laptop.

     `def` is not a second kind of switch. It is only what to assume for a
     feature the server has no row for yet - which is every one of them until
     migration 013 is run. The tools the team already works with every day are
     true there so that deploying this does not take ESN away from them in the
     window before it runs; once a row exists the switch is the only thing that
     decides, and def never comes up again.

     After that, the fallbacks in order are: the server, then the last answer
     it gave, then def. Keeping the last answer is what stops a tool shut
     yesterday from flickering open on the next load. */
  /* Every switch carries the group it belongs to. Nothing else decides where
     a tool appears: the Tools page and the Owner switches both read this
     table and both sort it the same way, so adding a line here is the whole
     job of adding a tool - it lands in its group, in its place, in both.

     It carries the day the tool arrived as well. The front page says what is
     newest, and what is newest depends on who is asking - the answer has to be
     the newest thing that account can actually open, not the newest thing
     there is. That used to be a second list written out by hand beside this
     one, which is a promise nobody kept: three tools shipped without it, so
     the front page went on advertising a tool from three weeks earlier.
     Adding a line here is still the whole job. */
  var FEATURES = [
    /* the key is 'journal' because that is what the database has stored
       against it since 015; the name is what it has actually been for months */
    { key:'journal', name:'Poetry', tier:'public', group:'Emortia',
      what:'The poems. Reading only – writing stays mine.' },
    { key:'tool:lyric-video', name:'Video & Artwork', since:'2026-08-19', tier:'mine', group:'Emortia',
      what:'The lyric video and the cover art tool.' },
    { key:'tool:solo', name:'Solo', since:'2026-12-07', tier:'mine', group:'Emortia',
      what:'The song splitter: a song pulled apart into vocals, drums, bass, keys and guitar, each with its own volume.' },
    { key:'tool:goals', name:'Year Goals', since:'2026-10-25', tier:'mine', group:'Emortia',
      what:'The year ahead and what it costs. Every row carries its owner, so opening it lets somebody keep their own list and never shows them mine.' },
    { key:'tool:whattodo', name:'What To Do', since:'2026-08-06', tier:'mine', group:'Emortia',
      what:'The job list. Whoever can open it can tick things off.' },
    { key:'tool:project-update', name:'Project Update', since:'2026-07-29', tier:'tooway', group:'Field operations',
      what:'The rollout figures, and any other project’s Excel reports.' },
    { key:'tool:team', name:'Team Directory', since:'2026-08-27', tier:'tooway', group:'People & work',
      what:'Names, mobiles, NIC numbers and vehicles. Opening it lets the team read and copy; adding and removing stays mine.' },
    { key:'tool:field-config', name:'Field Config', since:'2026-08-27', tier:'tooway', group:'Field operations',
      what:'Vendor commands, logins and UMPT passwords. Opening it lets the team read and copy; editing stays mine.' },
    { key:'tool:attendance', name:'Daily Attendance', since:'2026-09-05', tier:'tooway', group:'People & work',
      what:'Who was on site, from a photo at each end of the shift. Anyone who can open it can clock in and name faces; the roster is mine.' },
    { key:'tool:swap', name:'Austin SWAP', since:'2026-09-22', tier:'tooway', group:'Field operations',
      unlisted:'2026-11-16: Tooway Warehouse took its place on the Tools page. The folder, the switch and everything already filed stay exactly where they are, so old links still open and the records are still readable - it is off the directory, not gone.',
      what:'The swap removals. Whoever can open it can file what came off a tower.' },
    /* Austin SWAP stays here, and its folder stays where it is - unlisted on
       the Tools page from 16 November, so old links and everything already
       filed still work. */
    { key:'tool:warehouse', name:'Tooway Warehouse', since:'2026-11-16', tier:'tooway', group:'Design & materials',
      what:'The Tooway warehouse: stock in and out, notes, drums. Tooway can see it; only I can file, issue or change stock.' },
    { key:'tool:esn', name:'ESN Sharing', since:'2026-08-17', tier:'tooway', group:'Field operations',
      what:'Filing an ESN from the field.' },
    { key:'tool:design-extractor', name:'Design Extractor', since:'2026-08-13', tier:'tooway', group:'Design & materials',
      what:'Reading the design workbooks.' },
    { key:'tool:materials', name:'Material Codes', since:'2026-09-04', tier:'tooway', group:'Design & materials',
      what:'Every material code and what it is. Reading and copying only; uploading stays mine.' },
    { key:'tool:bom', name:'BOM Builder', since:'2026-08-12', tier:'tooway', group:'Design & materials',
      what:'Turning a design into an order.' },
    { key:'tool:site-access', name:'Site Access Lookup', since:'2026-07-26', tier:'tooway', group:'Site intelligence',
      what:'The site list – depot, contact, permissions.' },
    { key:'tool:site-data', name:'Site Data Lookup', since:'2026-07-26', tier:'tooway', group:'Site intelligence',
      what:'The technical profile for every site.' },
    { key:'tool:rf-jumper', name:'RF Jumper Codes', since:'2026-09-15', tier:'tooway', group:'Field operations',
      what:'The jumper colour code for every band combination, and the labelling scenarios, from the Huawei SOP.' },
    { key:'tool:gin-extractor', name:'GIN Extractor', since:'2026-07-26', tier:'tooway', group:'Design & materials',
      what:'Pulling material lines out of SAP notes.' },
    { key:'tool:wh24', name:'WH24 Material Checker', since:'2026-10-01', tier:'tooway', group:'Design & materials',
      what:'What can be collected from the warehouse, off WorkHub24. Anyone who can open it can mark a ticket collected; syncing from WorkHub is mine.' }
  ];
  var BY_KEY = {};
  FEATURES.forEach(function (f) { BY_KEY[f.key] = f; });

  /* ------------------------------------------------------- order and group

     A to Z, groups included, and nothing positioned by hand. The table above
     is in the order it grew in; a list on screen that keeps that order is
     asking whoever reads it to remember when each tool was written.

     localeCompare rather than < so that case and accents do not decide it,
     and numeric so a hypothetical "Tool 10" sorts after "Tool 9". */
  function byName(a, b) {
    return String(a && a.name || '').localeCompare(String(b && b.name || ''),
      undefined, { sensitivity: 'base', numeric: true });
  }
  function groupOf(key) { return (BY_KEY[key] && BY_KEY[key].group) || 'Other'; }

  /* Takes anything carrying a name and a group - the features themselves, or
     the Tools page's cards once they have been given one - and hands back
     [{ group, items }] with both levels sorted. */
  function grouped(items) {
    var list = Array.isArray(items) ? items : FEATURES;
    var seen = {}, out = [];
    list.forEach(function (f) {
      var g = (f && f.group) || 'Other';
      if (!seen[g]) { seen[g] = { group: g, items: [] }; out.push(seen[g]); }
      seen[g].items.push(f);
    });
    out.forEach(function (g) { g.items.sort(byName); });
    return out.sort(function (a, b) {
      return String(a.group).localeCompare(String(b.group), undefined,
        { sensitivity: 'base', numeric: true });
    });
  }
  /* ------------------------------------------------------------ the tiers

     Three, and every one of them answers a different question:

       public   anyone at all, signed in or not
       tooway   an account carrying the staff role, and the owner
       mine     the owner alone

     The same three words are the tier column in feature_locks, so what the
     switch on the Owner page says and what the database enforces are the
     same string in both places rather than a boolean here translated into a
     policy there. This is the copy of the answer, not the answer: the
     policies in migration 015 are what actually refuse. */
  /* Four audiences, widest first. 'admin' sits between the team and me: the
     office admins reach it and the team does not, which is the one shape the
     other three could not express. It is narrower than tooway despite the
     admin also keeping two tooway tools - those two are named in EDITABLE and
     are a separate thing from the tier. */
  var TIERS = ['public', 'tooway', 'admin', 'mine'];
  function okTier(t) { return TIERS.indexOf(String(t)) > -1 ? String(t) : null; }

  /* Something not in the table is not a mistake to be forgiven. A tool page
     that asks about a key nobody declared gets the careful answer. */
  function defaultTier(feature) {
    return (BY_KEY[feature] && okTier(BY_KEY[feature].tier)) || 'mine';
  }
  /* the old boolean, for anything still asking it: "starts open to the team" */
  function defaultOf(feature) { return defaultTier(feature) !== 'mine'; }

  /* The last answer, so a page can decide before the server has replied.
     Only the tiers are kept; the note and the timestamp are the Owner page's
     business and it is online when it reads them. */
  /* Migration 089 made who can open a feature a set of ticks rather than one tier: any of
     public, tooway and admin, each on its own. An empty set is "only me". The tier is still
     answered (tierOf) as the widest audience ticked, for anything that only wants a word. */
  var AUDIENCES = ['public', 'tooway', 'admin'];
  function audFromTier(t) {
    return t === 'public' ? ['public'] : t === 'tooway' ? ['tooway'] : t === 'admin' ? ['admin'] : [];
  }
  function tierFromAud(a) {
    return a.indexOf('public') > -1 ? 'public' : a.indexOf('tooway') > -1 ? 'tooway'
      : a.indexOf('admin') > -1 ? 'admin' : 'mine';
  }
  function okAud(a) {
    return Array.isArray(a) ? AUDIENCES.filter(function (x) { return a.indexOf(x) > -1; }) : null;
  }
  function audOfRow(r) {
    r = r || {};
    return okAud(r.aud) || audFromTier(okTier(r.tier) || (r.unlocked ? 'tooway' : 'mine'));
  }

  /* The last answer, so a page can decide before the server has replied. Only the sets are
     kept; the note and the timestamp are the Owner page's business and it is online when it
     reads them. v3 because v2 held tiers, and a tier read as a set would be wrong. */
  var LKEY = 'emortia_locks_v3';
  function cached() {
    try {
      var v = JSON.parse(localStorage.getItem(LKEY) || 'null');
      return (v && typeof v === 'object') ? v : null;
    } catch (e) { return null; }
  }
  function remember(l) {
    var flat = {};
    Object.keys(l || {}).forEach(function (k) { flat[k] = audOfRow(l[k]); });
    LOCKS = l || LOCKS;
    try { localStorage.setItem(LKEY, JSON.stringify(flat)); } catch (e) {}
  }

  var LOCKS = null, locksAsked = null;
  function locks() {
    if (locksAsked) return locksAsked;
    locksAsked = (function () {
      if (!remote() || !window.DB || !window.DB.featureLocks) return Promise.resolve({});
      return window.DB.featureLocks().then(function (l) { LOCKS = l; remember(l); return l; })
        .catch(function () { return {}; });
    })();
    return locksAsked;
  }
  /* server first, then what it last said, then where the thing starts */
  function audOf(feature) {
    if (LOCKS && LOCKS[feature]) return audOfRow(LOCKS[feature]);
    var c = cached();
    if (c && okAud(c[feature])) return okAud(c[feature]);
    return audFromTier(defaultTier(feature));
  }
  function tierOf(feature) { return tierFromAud(audOf(feature)); }
  /* kept as the boolean it always was, for anything still asking */
  function state(feature) { return audOf(feature).length > 0; }

  /* Whether the person holding this page may reach the thing. Public is the
     only answer that does not need a session at all - which is the whole
     point of having a public tier, and why this is asked before isOwner(). */
  function mayReach(tier) {
    if (tier === 'public') return true;
    if (tier === 'tooway') return isStaff();
    if (tier === 'admin') return isOwner() || isAdmin();
    return isOwner();
  }
  /* Per feature, off the set - the same question may_read() answers in 089. An office admin
     reaches what has Admin ticked, and the two tools they keep (EDITABLE) wherever Tooway is
     ticked on them; staff reach what has Tooway ticked. */
  function allowed(feature) {
    if (!feature) return false;
    var a = audOf(feature);
    if (a.indexOf('public') > -1) return true;
    if (isOwner()) return true;
    if (isAdmin()) return a.indexOf('admin') > -1
      || (a.indexOf('tooway') > -1 && EDITABLE.indexOf(feature) > -1);
    if (a.indexOf('tooway') > -1) return isStaff();
    return false;
  }
  /* the async form, for a page deciding whether to open at all */
  function allow(feature) {
    if (!feature) return Promise.resolve(false);
    if (isOwner()) return Promise.resolve(true);
    return locks().then(function () { return allowed(feature); });
  }

  function protect(opts) {
    opts = opts || {};
    var root = document.documentElement;
    /* Which tool this page is, remembered for applyOwner - the role arrives
       later, from the server, and the calls that re-apply it when it does are
       nowhere near this one. */
    PAGE_FEATURE = opts.feature || PAGE_FEATURE;
    applyOwner();

    /* A page with a switch on it cannot answer out of its own head - the
       answer is on the server. Which way it waits depends on what it is:

       Something that is mine stays hidden until it knows. Showing it and
       taking it back would leak the very thing the gate is for.

       Something that is the team's paints straight away on the last answer -
       these are opened dozens of times a day and a round trip in front of
       every one of them is a tax on the common case. If it comes back shut it
       is shut then, which is a moment of a tool the team had yesterday and
       nothing they have not already seen. */
    /* Public needs no session at all - that is what the word means - so it is
       asked before anything else. Otherwise a page at the public tier would
       still put a sign-in form in front of somebody who is entitled to walk
       straight in. It paints at once and only takes itself back if the server
       says the tier has since moved. */
    if (opts.feature && !isOwner() && tierOf(opts.feature) === 'public') {
      if (signedIn()) { showChip(); verifyRemote(); }
      allow(opts.feature).then(function (ok) {
        if (ok) return;
        try { guard({ owner: signedIn() }); } catch (e) {}
      });
      return;
    }

    if (opts.feature && !isOwner() && signedIn()) {
      var show = function () { root.style.visibility = ''; };
      /* The page is shown again only once the refusal is actually on screen,
         never merely because we decided to refuse. Revealing first and
         mounting after is how the whole tool came up unguarded. */
      var deny = function (reveal) { try { guard({ owner: true }, reveal); } catch (e) { if (reveal) reveal(); } };
      if (!allowed(opts.feature)) {                       // shut as far as we know
        var refused = false;
        root.style.visibility = 'hidden';
        allow(opts.feature).then(function (ok) {
          if (ok) { show(); showChip(); verifyRemote(); return; }
          refused = true;
          deny(show);
        });
        /* The failsafe is for not knowing, not for having been refused. A
           page still waiting for an answer is shown rather than left blank;
           a page that has been refused waits for its gate however long the
           body takes, because showing it is the leak. */
        setTimeout(function () { if (!refused && root.style.visibility === 'hidden') show(); }, 5000);
        return;
      }
      showChip(); verifyRemote();
      allow(opts.feature).then(function (ok) { if (!ok) deny(); });
      return;
    }

    if (opts.owner ? isOwner() : signedIn()) {
      showChip();
      /* the page opens either way - this only tells them if the far end has
         since forgotten who they are, rather than letting it look empty */
      verifyRemote();
      locks();                     // warmed, so allowed() can answer in place later
      return;
    }
    root.style.visibility = 'hidden';
    var open = function () {
      root.style.visibility = '';
      try { guard(opts); } catch (e) { /* never leave the page invisible */ }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', open, { once: true });
    else open();
    setTimeout(function () { if (root.style.visibility === 'hidden') root.style.visibility = ''; }, 4000);
  }

  /* Everything that used to key off the passphrase keys off the account now.
     Set before anything else reads it: this file loads ahead of every page's
     own script, and window.IS_OWNER is read all over the tools. */
  var PAGE_FEATURE = '';
  function applyOwner(feature) {
    feature = feature || PAGE_FEATURE;
    var on = isOwner();
    window.IS_OWNER = on;
    /* Who may change what is on this page. The same thing as IS_OWNER on every
       tool but the two an office admin keeps, which is why it is a second flag
       rather than a looser IS_OWNER: nothing that reads IS_OWNER today starts
       letting somebody else through because this exists. */
    window.CAN_EDIT = feature ? mayEdit(feature) : on;
    var run = function () {
      document.documentElement.classList.toggle('owner', on);
      document.documentElement.classList.toggle('editor', window.CAN_EDIT);
    };
    if (document.documentElement) run(); else addEventListener('DOMContentLoaded', run);
    return on;
  }

  async function obeyRevoke() {
    var s = session();
    if (!s || !window.DB || !window.DB.revokedAt) return;
    try {
      var at = await window.DB.revokedAt();
      if (!at) return;
      var cut = new Date(at).getTime();
      var issued = s.until - MS;                 // when this session began
      if (cut >= issued) {
        clear();
        try { if (window.DB.signOut) await window.DB.signOut(); } catch (e) {}
        try { location.reload(); } catch (e) {}
      }
    } catch (e) {}
  }
  /* after the page has settled, so it never delays first paint */
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('load', function () { setTimeout(obeyRevoke, 1200); });
  }

  window.Access = {
    signedIn: signedIn, currentUser: currentUser, currentName: currentName, currentEmail: currentEmail,
    daysLeft: daysLeft, isOwner: isOwner, ownerBy: ownerBy,
    signIn: signIn, signUp: signUp, signOut: signOut, guard: guard, protect: protect,
    rename: rename, refresh: refresh, verifyRemote: verifyRemote,
    allowed: allowed, allow: allow, locks: locks,
    /* the three tiers, and who the person holding the page is under them */
    TIERS: TIERS, tierOf: tierOf, defaultTier: defaultTier, mayReach: mayReach,
    AUDIENCES: AUDIENCES, audOf: audOf, audFromTier: audFromTier, tierFromAud: tierFromAud,
    isStaff: isStaff, myRole: myRole, isAdmin: isAdmin, mayEdit: mayEdit,
    mayUse: mayUse, obeyRevoke: obeyRevoke,
    EDITABLE: EDITABLE,
    FEATURES: FEATURES, defaultOf: defaultOf, rememberLocks: remember,
    grouped: grouped, groupOf: groupOf, byName: byName,
    canSignUp: remote, applyOwner: applyOwner, chip: showChip,
    makeUserLine: makeUserLine, CSS: CSS, gateMarkup: gateMarkup, wire: wire,
    /* the motion setting, for a tool with an ambient scene to read. It also
       arrives on window as an em:anim event when it changes. */
    ANIM_STEPS: ANIM_STEPS, anim: animNow, animLightning: animLightning,
    setAnim: setAnim, setAnimLightning: setAnimLightning,
    /* the PBKDF2 pair, so a tool can put a password in front of something
       destructive without inventing its own crypto */
    derive: derive, randomSalt: randomSalt, sameSecret: same,
    days: DAYS, userCount: USERS.length
  };

  applyOwner();
  handleHash();

  /* The Supabase client is an ES module fetched from a CDN, and the first call
     that needs it waits for that fetch - measured at 8.6s on a cold page, all
     of it after the button was pressed. Pulling it in now means it arrives
     while the password is still being typed. */
  try { if (remote()) window.DB.client(); } catch (e) {}
})();
