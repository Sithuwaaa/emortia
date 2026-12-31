/* db.js - the only file that talks to storage.

   Every tool goes through this. Nothing else should call supabase, fetch a
   data.json, or write to IndexedDB, so there is exactly one place to look when
   data goes somewhere unexpected.

   The shape all the lookup tools work in is {cols, rows}: cols is an array of
   the sheet's own headings, rows is an array of arrays in that order. Postgres
   holds each row as jsonb keyed by heading, so the order lives in `datasets`
   and the translation happens here.

   Order of truth:
     server  - what everyone sees, and the only source there is
     cache   - IndexedDB, so the page opens offline and paints before the
               network answers. Only ever a copy of what the server already
               handed this browser, and emptied on the way out.

   There was a third: a data.json committed beside each lookup tool, read when
   the server had nothing. It is gone. Every file in this repository is served
   by GitHub Pages, so those two files put 5,934 sites with their contacts and
   access permissions, and 13,000 technical profiles, at a guessable URL that
   wanted no account and no session - underneath row level policies that were
   guarding the same rows in the database. Deleted, purged from the history,
   and the fetch that read them is gone with them.

   Load returns the cached copy first if there is one, then quietly replaces it
   when the server answers. */
(function(){
  const CFG = window.SUPABASE_CONFIG || {};
  const CACHE_DB = 'emortia_cache', CACHE_STORE = 'ds';
  /* READ HERE, NOT IN loadLib(). document.currentScript is only non-null
     while a script is first executing; by the time anything calls client()
     it is null, and the vendored path would be resolved against the page
     instead of against this file - right for the tools two levels down,
     wrong for the site root, which loads db.js from tools/_lib. */
  const SELF_URL = (document.currentScript && document.currentScript.src) || location.href;
  /* ---- THE SUPABASE LIBRARY IS A FILE IN THIS REPOSITORY ----

     It used to be `import('https://esm.sh/@supabase/supabase-js@2')`, and
     every one of those words was a problem:

       esm.sh   a third party, and the only external host this site loads
                code from that is not cdnjs or jsdelivr
       @2       AN UNPINNED RANGE. Whatever esm.sh served that minute
                became the database layer of every tool here. A breaking
                2.x release would have reached production with no deploy,
                no commit and no warning.
       import   not one request. That specifier returns a 503-byte stub
                which imports six more modules from the same host, so a
                cold load of any database-backed tool was a seven-request
                waterfall before it could ask a single question.

     Any one of those failing - the host down, a bad publish, a slow
     waterfall - stopped Material Codes, WH24, attendance, goals and the
     rest, and nothing here could do anything about it. That is why this
     changed. The migrated design canvas not loading the tool is a BONUS,
     not the reason: if the probe comes back saying the canvas blocks
     something else entirely, this was still the right change.

     PINNED, 9 November 2026: @supabase/supabase-js 2.119.0, the UMD
     build, 219,856 bytes.
       sha256 a867edbcfb029370aeec7223dd6180b560b621fbe3bc64c6584fb0369d1b7bce
     Downloaded from cdn.jsdelivr.net and unpkg independently and compared:
     identical, byte for byte, which is what the hash above records. To
     move it, download the new version, check the two CDNs agree, replace
     the file, change these three lines, and say so in a commit - which is
     the entire point of it being here.

     It is the UMD build because it is the only genuine single file: the
     package's own ESM entry, and jsDelivr's +esm, are both shims that
     import the sub-packages separately and would rebuild the waterfall.
     UMD means a <script> and a global rather than import(), so the tag is
     injected below on first use - nothing was added to the twenty pages
     that load db.js, and a page that never touches the database never
     fetches the 56 kB (gzipped) it costs. */
  const LIB = '../_lib/vendor/supabase-js-2.119.0.js';
  const LIB_VERSION = '2.119.0';

  /* Injected once, on the first client(), and awaited. The <script> is
     resolved against this file's own URL rather than the page's, because
     db.js is loaded from ../_lib by tools two directories deep and from
     tools/_lib by the site root, and a relative path that is right for one
     is wrong for the other. */
  /* WHY THE CLIENT IS EMPTY, KEPT RATHER THAN THROWN AWAY.

     Every caller below used to say the same sentence when client() came
     back null: "Supabase is not configured - the anon key is missing from
     tools/_lib/supabase-config.js". There are two ways to get a null
     client and only one of them is that, so half the time the message
     named a file that was perfectly correct.

     It cost a real afternoon. The migrated design canvas showed exactly
     that sentence, the key was present in the file it named, and the
     search went to the config and to the sign-in before anyone thought to
     doubt the message. A guess dressed as a diagnosis is worse than no
     diagnosis - it tells you where NOT to look.

     So the reason is carried, and noClient() says which one it was. */
  let libError = null;
  /* exposed on DB below, so a page or a check can ask whether the primary
     copy actually served - a silent fallback is a broken deploy nobody sees */
  let libUsedFallback = false;
  function noClient(){
    if (libError) return new Error(libError.message);
    if (!CFG.url || !CFG.anonKey) {
      return new Error('Supabase is not configured - the anon key is missing '
                     + 'from tools/_lib/supabase-config.js.');
    }
    return new Error('The database is not reachable just now.');
  }

  let libPromise = null;
  function loadLib(){
    if (window.supabase && window.supabase.createClient) {
      return Promise.resolve(window.supabase);
    }
    if (libPromise) return libPromise;

    let local;
    try { local = new URL('vendor/supabase-js-' + LIB_VERSION + '.js', SELF_URL).href; }
    catch (e) { local = LIB; }

    /* THE FALLBACK, AND WHY IT IS NOT A RETREAT.

       The local file is the primary and the point: one request, same
       origin, pinned, nothing outside this repository. But a file that
       has to be deployed can fail to deploy, and on 9 November it did -
       the pages went live asking for the new db.js while Pages had not
       yet published the vendored file beside it, and every database tool
       on the site could not make a client. A deploy race took the whole
       site's data layer down, which is a worse failure than the one the
       vendoring was removing.

       So: if the local copy does not load, fetch the IDENTICAL build
       from jsDelivr - same version, same bytes, same sha256 recorded
       above - and carry on. That is not the old dependency coming back.
       The old one was an unpinned @2 range resolved through a thirteen
       request waterfall on every cold load; this is one request, for one
       pinned file, only when the primary is missing. */
    const remote = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@'
                 + LIB_VERSION + '/dist/umd/supabase.js';

    const inject = src => new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = () => {
        if (window.supabase && window.supabase.createClient) resolve(window.supabase);
        /* loaded and still no global is a corrupt or wrong file, and it
           must not look like a network problem */
        else reject(new Error('The database library loaded but is not the '
                            + 'expected build (' + src + ').'));
      };
      el.onerror = () => reject(new Error('The database library could not be '
                            + 'loaded from ' + src + '.'));
      (document.head || document.documentElement).appendChild(el);
    });

    libPromise = inject(local).catch(first => {
      /* say it, every time: a site quietly running on the fallback has a
         broken deploy nobody is looking at */
      console.warn('The vendored database library did not load (' + first.message
                 + ') - falling back to the pinned copy on jsDelivr.');
      libUsedFallback = true;
      return inject(remote);
    });
    return libPromise;
  }

  let clientPromise = null;
  /* the resolved client, so a channel can be closed without awaiting again */
  let clientSync = null;
  function client(){
    if (!CFG.url || !CFG.anonKey) return Promise.resolve(null);
    if (!clientPromise){
      clientPromise = loadLib()
        .then(m => clientSync = m.createClient(CFG.url, CFG.anonKey, {
          auth: { persistSession: true, autoRefreshToken: true }
        }))
        /* AND THEN WAIT FOR THE SESSION, which is the difference between a
           client that exists and a client that can read anything.

           createClient returns immediately and restores the stored session
           afterwards, so a select issued in between goes out with the anon
           key alone. On a table whose policy is may_read('tool:...') that
           is not an error - it is 0 rows and HTTP 200. materialsLoad's
           pager breaks on the short page, so the tool painted an EMPTY
           LIST and said nothing was wrong, until some later reconcile put
           it right. 361 of those in a day, against 118 real reads: three
           empty first loads for every good one.

           getSession() is the documented way to await that restoration. It
           resolves to null for a visitor who is not signed in, which is
           not a failure and must not be treated as one - the await is for
           the timing, not the answer. clientSync is assigned before it, so
           a channel can still be torn down if this step throws. */
        .then(async c => {
          if (c) { try { await c.auth.getSession(); } catch (e) {} }
          return c;
        })
        .catch(e => { libError = e; console.warn('Supabase client unavailable:', e.message); return null; });
    }
    return clientPromise;
  }
  const configured = () => !!(CFG.url && CFG.anonKey);

  /* ---------------------------------------------------------- local cache */
  function idb(){
    return new Promise((res, rej) => {
      const r = indexedDB.open(CACHE_DB, 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(CACHE_STORE)) r.result.createObjectStore(CACHE_STORE); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function cacheGet(k){
    try { const db = await idb();
      return await new Promise(res => { const t = db.transaction(CACHE_STORE).objectStore(CACHE_STORE).get(k);
        t.onsuccess = () => res(t.result); t.onerror = () => res(null); });
    } catch(e){ return null; }
  }
  async function cacheSet(k, v){
    try { const db = await idb();
      return await new Promise(res => { const t = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).put(v, k);
        t.onsuccess = () => res(1); t.onerror = () => res(0); });
    } catch(e){ return 0; }
  }

  /* ---------------------------------------------------------------- auth */
  async function session(){
    const c = await client(); if (!c) return null;
    const { data } = await c.auth.getSession();
    return data ? data.session : null;
  }
  async function signIn(email, password){
    const c = await client();
    if (!c) throw noClient();
    const { data, error } = await c.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    return data.session;
  }
  /* Returns {user, session}. Whether a session comes back depends on the
     project: with email confirmation switched on Supabase hands back a user
     and no session until the link in the email is clicked. The caller has to
     handle both, because only the project owner knows which it is. */
  async function signUp(email, password, meta){
    const c = await client();
    if (!c) throw noClient();
    const { data, error } = await c.auth.signUp({ email, password, options: { data: meta || {} } });
    if (error) throw new Error(error.message);
    return data;
  }

  /* Signing in by username: the account is keyed by the address, so the name
     has to be turned back into one first. The function on the server returns
     one address for one exact name and nothing else. */
  async function emailForUsername(username){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.rpc('email_for_username', { uname: username });
    if (error) return null;
    return data || null;
  }

  /* Who am I, by name. Asked on the way in so the site can show the name
     somebody chose rather than working one out from their address. */
  async function myProfile(){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.rpc('my_profile');
    if (error || !data || !data.length) return null;
    return data[0];
  }

  async function setUsername(name){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const { data, error } = await c.from('profiles')
      .update({ username: name }).eq('id', s.user.id).select().single();
    if (error){
      /* the unique index is what actually decides it, so say what it means */
      if (/duplicate|unique/i.test(error.message)) throw new Error('That name is taken.');
      if (/violates check|profiles_username_shape/i.test(error.message))
        throw new Error('A name is 3 to 32 letters, numbers, dots, dashes or underscores.');
      throw new Error(error.message);
    }
    return data;
  }
  /* Signing out takes the cached datasets with it. The cache is only ever a
     copy of what the server already handed this browser, but leaving it there
     means a laptop that has been signed out still has the site list on it, and
     an account whose role was taken away yesterday still opens the tool today
     from cache. Cheap to refill from the server; not worth leaving behind. */
  async function cacheClear(){
    try { const db = await idb();
      return await new Promise(res => {
        const t = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).clear();
        t.onsuccess = () => res(1); t.onerror = () => res(0); });
    } catch(e){ return 0; }
  }
  async function signOut(){
    const c = await client();
    if (c) await c.auth.signOut();
    await cacheClear();
  }
  async function onAuth(fn){
    const c = await client(); if (!c) return;
    c.auth.onAuthStateChange((_e, s) => fn(s));
  }

  /* ------------------------------------------------------------- reading */
  const TABLE  = { site_access: 'sites',   site_data: 'site_data' };
  const KEYCOL = { site_access: 'site_id', site_data: 'site_id' };

  /* "The server has nothing newer." A distinct object rather than null,
     because null already means "nothing published yet", and rather than the
     dataset, because the whole point is that no dataset was read. */
  const UNCHANGED = { unchanged: true };

  async function fetchRemote(key, known){
    const c = await client(); if (!c) return null;
    const table = TABLE[key]; if (!table) throw new Error('No table mapped for "' + key + '"');

    const meta = await c.from('datasets').select('cols,row_count,updated_at').eq('key', key).maybeSingle();
    if (meta.error) throw new Error(meta.error.message);
    if (!meta.data) return null;                       // nothing published yet

    /* THE COMPARISON BEFORE THE COST.
       site_access is 5,940 rows and 4.2 MB of JSON over six pages, and it
       was last published on 1 October. Every tool that opens re-read all of
       it, and so did every reconcile of the Site Access tool - measured at
       about 124 full reads a day of bytes that had not moved in a month,
       roughly 509 MB. The meta row above was ALREADY being fetched and
       already carried the answer; it was read, used for the column list,
       and its timestamp thrown away. Same shape as wh24's full read per changed row
       and the done count rebuilt from a rounded percentage: the cheap
       answer existed and was consulted after the bill.

       GATED ON THE FULL TIMESTAMP, NOT ON savedAt. savedAt is
       updated_at.slice(0,10) - a date - so two publishes on the same day
       would look identical and the second one would never arrive. A stale
       dataset served as current is a wrong figure on screen, which is the
       one outcome this must not have. 'stamp' is the whole timestamp and
       exists for no other purpose.

       row_count is checked too: a cache truncated by a storage quota has
       the right stamp and the wrong rows, and that must re-read rather than
       be trusted.

       A cache written before 'stamp' existed has none, so it fails the test
       and is re-read once, which rewrites it with one. Nothing to migrate. */
    if (known && known.stamp && meta.data.updated_at &&
        known.stamp === meta.data.updated_at &&
        known.rows === meta.data.row_count) return UNCHANGED;

    const cols = meta.data.cols || [];

    // PostgREST caps a response, so walk it in pages rather than trusting one call
    const PAGE = 1000; let from = 0, out = [];
    for(;;){
      const { data, error } = await c.from(table).select('data').range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      out = out.concat(data || []);
      if (!data || data.length < PAGE) break;
      from += PAGE;
    }
    const rows = out.map(o => cols.map(cn => { const v = o.data ? o.data[cn] : ''; return v == null ? '' : String(v); }));
    return { cols, rows, savedAt: (meta.data.updated_at || '').slice(0, 10),
             stamp: meta.data.updated_at || '', source: 'server' };
  }

  /* Hand back the fastest thing available, then upgrade in place.
     onUpdate is called again if the server turns out to have something newer.

     There used to be a third answer here: a data.json committed beside the
     tool, fetched when the server had nothing. It was the reason the tier on
     these tables meant nothing - GitHub Pages serves every file in this
     repository, so the same rows the policy was guarding sat at a guessable
     URL with no account and no session. The files are gone and so is the
     fetch. The server or nothing: a tool that says it is empty is telling the
     truth, and a tool quietly serving a public copy of what it claims to be
     protecting is not.

     The per-device cache stays. It only ever holds what the server already
     handed this browser, it is cleared on the way out, and it is what makes
     the tool work in a lift. */
  async function load(key, onUpdate){
    const cached = await cacheGet(key);
    const refresh = (async () => {
      if (!configured()) return null;
      try {
        const remote = await fetchRemote(key, cached && cached.stamp
          ? { stamp: cached.stamp, rows: (cached.rows || []).length } : null);
        /* Nothing newer: the cache is already right, so it is not rewritten
           and no caller is told anything happened. */
        if (remote === UNCHANGED) return UNCHANGED;
        if (remote){ await cacheSet(key, remote); return remote; }
      } catch(e){ console.warn('Supabase read failed, staying on the cached copy:', e.message); }
      return null;
    })();

    if (cached){
      refresh.then(r => { if (r && r !== UNCHANGED && onUpdate && r.savedAt !== cached.savedAt) onUpdate(r); });
      return cached;
    }
    const remote = await refresh;
    if (remote && remote !== UNCHANGED) return remote;
    /* Nothing here and nothing there. Said as an empty dataset rather than an
       exception, so the tool can put its own sentence on screen. */
    return { cols: [], rows: [], savedAt: '', source: 'empty' };
  }

  /* ------------------------------------------------------------- writing */
  /* Replace a dataset wholesale. Chunked, because a few thousand rows in one
     request is megabytes of JSON and PostgREST will refuse it. onConflict on
     the natural key is what makes re-uploading a corrected sheet update the
     rows instead of piling up duplicates. */
  async function publish(key, cols, rows, onProgress){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - the write policies check auth.uid(), so uploads fail without a session.');

    const table = TABLE[key], keyCol = KEYCOL[key];
    const idx = cols.indexOf(cols.find(cn => cn.toLowerCase().replace(/[^a-z]/g,'') === 'siteid') || cols[0]);

    const recs = [...rows.map(r => {
      const o = {}; cols.forEach((cn, i) => { o[cn] = r[i] == null ? '' : String(r[i]); });
      const rec = {}; rec[keyCol] = String(r[idx] || '').trim(); rec.data = o; return rec;
    }).filter(r => r[keyCol])
  .reduce((m, r) => (m.set(r[keyCol], r), m), new Map()).values()];

    const CHUNK = 500;
    for (let i = 0; i < recs.length; i += CHUNK){
      const { error } = await c.from(table).upsert(recs.slice(i, i + CHUNK), { onConflict: keyCol });
      if (error) throw new Error(error.message);
      if (onProgress) onProgress(Math.min(i + CHUNK, recs.length), recs.length);
    }

    const { error: mErr } = await c.from('datasets').upsert(
      { key, cols, row_count: recs.length, updated_at: new Date().toISOString(), updated_by: s.user.id },
      { onConflict: 'key' });
    if (mErr) throw new Error(mErr.message);

    const saved = { cols, rows, savedAt: new Date().toISOString().slice(0, 10), source: 'server' };
    await cacheSet(key, saved);
    return recs.length;
  }

  /* Empty a published list (the site lists): every row goes, and the heading row is kept with a count of 0 so
     every open tab is told through the same live channel a publish uses. Owner only - the policies on the
     table and on datasets are "for all using (is_owner())", so anybody else deletes nothing and the count
     that comes back says so. */
  /* ONE PREDICATE, SHARED BY THE COUNT AND THE DELETE.

     The delete used to read .not(keycol,'is',null) while the count read the
     whole table. A row with a null keycol therefore survived the delete and
     was never in the number the confirm box showed - and row_count was then
     written as a flat 0, so the heading said the list was empty over rows
     that were still there. The tool reporting success for work it did not
     do is the shape being removed everywhere else in this repo.

     "is null OR is not null" is true of every row, nulls included. It is
     spelled out rather than left as an unfiltered delete because PostgREST
     treats a delete with no filter as a mistake worth refusing, and because
     the count has to be able to ask for exactly the same set. Proved on a
     throwaway table with two null-keycol rows among five: the old predicate
     took 3, this one takes 5. */
  const everyRow = k => k + '.is.null,' + k + '.not.is.null';

  async function datasetCount(key){
    const c = await client(); if (!c) return { n: null, error: 'offline' };
    const table = TABLE[key]; if (!table) return { n: null, error: 'No table mapped for "' + key + '"' };
    const { count, error } = await c.from(table)
      .select(KEYCOL[key], { count: 'exact', head: true }).or(everyRow(KEYCOL[key]));
    if (error) return { n: null, error: /jwt|not authenticated|row-level security|permission/i.test(error.message)
      ? 'Your sign-in has run out. Reload the page and sign in again.' : error.message };
    return { n: count || 0, error: null };
  }
  async function datasetWipe(key){
    const c = await client(); if (!c) throw noClient();
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const table = TABLE[key]; if (!table) throw new Error('No table mapped for "' + key + '"');
    const { error, count } = await c.from(table)
      .delete({ count: 'exact' }).or(everyRow(KEYCOL[key]));
    if (error) throw new Error(/row-level security|permission/i.test(error.message) ? 'Only Sithara can empty this list.' : error.message);
    const removed = count || 0;

    /* THE HEADING IS NOT ALLOWED TO GUESS. row_count is no longer the
       constant 0 it used to be: it is what the delete left behind, read
       back through the same predicate the delete used. If anything
       survived - a policy that stopped short, a row written between the
       two calls - this throws with the real number instead of writing a 0
       over it. The read is a post-condition on the delete, not a second
       opinion about how many rows there were: it is the only way the two
       can be stopped from silently disagreeing. */
    const { count: left, error: lErr } = await c.from(table)
      .select(KEYCOL[key], { count: 'exact', head: true }).or(everyRow(KEYCOL[key]));
    if (lErr) throw new Error('Removed ' + removed + ' row(s), but could not confirm the list is empty: ' + lErr.message);
    if (left) throw new Error('Removed ' + removed + ' row(s), but ' + left +
      ' are still there. The list has not been marked empty.');

    const { error: mErr } = await c.from('datasets').update(
      { row_count: left, updated_at: new Date().toISOString(), updated_by: s.user.id }).eq('key', key);
    if (mErr) throw new Error(mErr.message);
    await cacheSet(key, { cols: [], rows: [], savedAt: '', source: 'server' });
    return removed;
  }

  /* Another device published; refresh without a reload. */
  /* ---- ONE LIVE CHANNEL, DONE THE SAME WAY EVERY TIME ----

     Five subscriptions here were written the same wrong way: create the
     channel, call the caller's reload on every event, never close it. That
     is the shape that cost WH24 882 MB in a day - one full read per changed
     row, in every tab that happened to be open.

     This wraps all five. The callers did not change: they still hand in a
     reload function and get called when something moves. What they get for
     free is

       COALESCED   a burst of events becomes one reload. A sync writing
                   hundreds of rows is one read, not hundreds. This is the
                   whole saving, and it needs nothing from the caller -
                   which is why it is here and not in five tools.
       CLOSED      the channel is torn down when the tab is hidden. An idle
                   background tab held an open subscription and received
                   rows it would never draw.
       REOPENED    and on becoming visible it resubscribes AND reloads,
                   because postgres_changes does not replay what was missed
                   while it was gone. Resubscribing without reloading is a
                   tab that looks live and is stale, which is the failure
                   this project keeps producing.
       BACKSTOP    a slow reconcile that depends on no event arriving, for
                   the case none of the above covers.

     Patching from the payload - the other half of what wh24 does - is NOT
     here, because it cannot be: only the caller knows how to put one row
     into its own model. Coalescing is what can be shared, and it is most of
     the money. */
  function liveChannel(make, reload, opts){
    opts = opts || {};
    const wait = opts.wait == null ? 1200 : opts.wait;
    const every = opts.every == null ? 900000 : opts.every;
    let ch = null, soon = null, beat = null, lastStatus = null, dead = false;

    const fire = (why) => { clearTimeout(soon); soon = null; try { reload(why); } catch (e) {} };
    const soonish = () => { if (soon) return; soon = setTimeout(() => { soon = null; fire(); }, wait); };

    const up = () => {
      if (ch || dead) return;
      ch = make(
        () => soonish(),
        (status) => {
          if (status === 'SUBSCRIBED' && lastStatus && lastStatus !== 'SUBSCRIBED')
            fire('channel returned after ' + lastStatus);
          lastStatus = status;
        });
    };
    const down = () => {
      if (!ch) return;
      try { clientSync && clientSync.removeChannel(ch); } catch (e) {}
      ch = null; lastStatus = null;
    };
    const pulse = (on) => {
      clearInterval(beat); beat = null;
      if (on) beat = setInterval(() => fire('periodic reconcile'), every);
    };
    const vis = () => {
      if (document.hidden) { down(); pulse(false); clearTimeout(soon); soon = null; }
      else { up(); pulse(true); fire('tab became visible'); }
    };

    if (typeof document !== 'undefined' && document.addEventListener)
      document.addEventListener('visibilitychange', vis);
    up(); pulse(true);

    return function off(){
      dead = true; down(); pulse(false); clearTimeout(soon);
      if (typeof document !== 'undefined' && document.removeEventListener)
        document.removeEventListener('visibilitychange', vis);
    };
  }

  async function subscribe(key, fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('ds-' + key)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'datasets', filter: 'key=eq.' + key }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------------------- workbooks
     A whole parsed workbook in one row of `books`. Unlike the lookup datasets
     this is not a table of records - it is many sheets of differing shapes, and
     each dataset carries its own sheet list. Ongoing has eleven sheets, Master
     eight with different names, so nothing here may assume a fixed set. */
  const BOOK_CACHE = k => 'book:' + k;

  async function publishBook(key, book){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - the write policies check auth.uid(), so uploads fail without a session.');

    const savedAt = book.savedAt || new Date().toISOString().slice(0, 10);
    const row = {
      key: key,
      sheets: book.sheets,
      sheet_order: book.order,
      saved_at: savedAt,
      bytes: book.bytes || null,
      updated_at: new Date().toISOString(),
      updated_by: s.user.id
    };
    const { error } = await c.from('books').upsert(row, { onConflict: 'key' });
    if (error) throw new Error(error.message);

    const saved = { sheets: book.sheets, order: book.order, savedAt: savedAt,
                    bytes: book.bytes || null, source: 'server' };
    await cacheSet(BOOK_CACHE(key), saved);
    return saved;
  }

  async function fetchBook(key){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.from('books')
      .select('sheets,sheet_order,saved_at,bytes,updated_at').eq('key', key).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return { sheets: data.sheets || {}, order: data.sheet_order || [],
             savedAt: (data.saved_at || data.updated_at || '').slice(0, 10),
             bytes: data.bytes || null, source: 'server' };
  }

  /* Server, then cache, then whatever the caller can bundle. onUpdate fires if
     the server turns out to be newer than the cache that was handed back. */
  /* No bundled workbook either. The two .xlsm files that used to stand in
     were committed, and therefore served by GitHub Pages to anyone who asked -
     the same hole the lookup datasets had, in a different directory. */
  async function loadBook(key, onUpdate){
    const cached = await cacheGet(BOOK_CACHE(key));
    const refresh = (async () => {
      if (!configured()) return null;
      try {
        const remote = await fetchBook(key);
        if (remote){ await cacheSet(BOOK_CACHE(key), remote); return remote; }
      } catch(e){ console.warn('Supabase read failed, staying on the local copy:', e.message); }
      return null;
    })();

    if (cached){
      refresh.then(r => { if (r && onUpdate && r.savedAt !== cached.savedAt) onUpdate(r); });
      return cached;
    }
    const remote = await refresh;
    return remote || null;
  }

  async function subscribeBook(key, fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('bk-' + key)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'books', filter: 'key=eq.' + key }, hit)
        .subscribe(status),
      fn);
  }

  /* ----------------------------------------------------------------- todos
     Rows rather than a blob, because two devices can be ticking things off at
     the same time and a whole-document write would have one clobber the other.
     Reads are cached so the list is there before the network answers. */
  const TODO_CACHE = 'todos';

  /* Returns {items, error}. A read that fails still hands back the cache so the
     page is usable, but the caller is told why - an empty list and a broken
     connection look identical on screen otherwise, and "nothing pending" is a
     bad way to find out the table was never created. */

  /* ------------------------------------------------------------ year goals

     Personal rows, not shared estate: the policy on `goals` is auth.uid() =
     owner in both directions, so a read here returns one person's list and
     can return nothing else. See migration 046.

     The tool talks to tools/goals/store.js and never to these directly.
     That boundary is why the tool needed no rewrite when it went from a
     browser key to a table - store.js swapped its backend and nothing else
     moved. */
  const GOALS = 'goals', GPREFS = 'goal_prefs';
  /* updated_at comes back because every write is CONDITIONED on it - see
     goalsWrite. It is not part of a goal and the page never shows it. */
  const GOAL_COLS = 'id,name,cat,target,saved,month,year,note,done,updated_at';

  async function goalsLoad(){
    const c = await client();
    if (!c) return { cur: null, goals: null, error: 'offline' };
    const [{ data: gs, error: ge }, { data: pf, error: pe }] = await Promise.all([
      c.from(GOALS).select(GOAL_COLS).order('year', { ascending: true }),
      c.from(GPREFS).select('cur').maybeSingle()
    ]);
    if (ge) return { cur: null, goals: null, error: goalsWhy(ge.message) };
    /* No prefs row yet is not an error - it is somebody who has never
       changed the currency. A missing TABLE is, and they read differently. */
    if (pe && !/no rows/i.test(pe.message || '')) return { cur: null, goals: null, error: goalsWhy(pe.message) };
    return { cur: (pf && pf.cur) || null, goals: gs || [], error: null };
  }

  const goalsWhy = m =>
      /could not find the table|relation .* does not exist/i.test(m)
        ? 'Year Goals is not switched on yet - run supabase/046_goals.sql.'
    : /jwt|not authenticated/i.test(m)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
    : /fetch|network|failed to|timeout/i.test(m)
        ? 'No connection just now - showing the copy kept on this device.'
    : m;

  /* Upsert rather than insert-or-update: the id comes from the browser, so
     the same goal edited on two devices converges on one row instead of
     becoming two. owner is left to the column default, which is auth.uid() -
     a client that tried to set it would be refused by the policy anyway, and
     that is the right way round. */
  /* ONE GOAL, AND ONLY IF IT IS STILL THE ONE WE READ.

     This used to be goalsSave(rows): every column of EVERY goal, upserted
     on each edit, with updated_at set unconditionally and compared to
     nothing. Last-writer-wins on whole rows, so a laptop that had been
     asleep could put back the whole year over a phone edit while the
     person was changing something unrelated - and nothing would say so.

     Two changes, and the second is the one that makes the first safe:

       ONE ROW. Only the goal that actually changed is written, so an
       untouched goal cannot be overwritten by a stale copy of itself.
       That alone closes the sleeping-laptop case and the resurrected-
       delete case, because a goal nobody edited here is never mentioned.

       updated_at AS A CONDITION, not a field. The update matches on the
       stamp the caller last saw. If another device has written since, it
       matches no row, PostgREST returns an empty set, and the write is
       REFUSED rather than applied. The caller is told which goal and why.

     A refused write and a failed write are different answers and this
     returns them differently: { ok, refused, error }. Throwing for both
     is how "your change did not save" became indistinguishable from "the
     network is down", in the one tool where nobody would notice. */
  async function goalsWrite(g, expected){
    const c = await client(); if (!c) return { ok: false, refused: false, error: 'offline' };
    const row = {
      id: g.id, name: g.name, cat: g.cat,
      target: g.target || 0, saved: g.saved || 0,
      month: g.month == null ? null : g.month,
      year: g.year, note: g.note || null, done: !!g.done,
      updated_at: new Date().toISOString()
    };

    /* No stamp means this device believes the goal is new. INSERT, not
       upsert: if the server already has that id, the unique violation is
       the answer - somebody else created it - and silently overwriting
       theirs is the bug this whole change is about. */
    if (!expected){
      const { data, error } = await c.from(GOALS).insert(row).select('id,updated_at');
      if (error){
        if (/duplicate key|already exists|23505/i.test(error.message || ''))
          return { ok: false, refused: true, error: 'already on the server, created elsewhere' };
        return { ok: false, refused: false, error: goalsWhy(error.message) };
      }
      return { ok: true, refused: false, error: null,
               stamp: data && data[0] ? data[0].updated_at : null };
    }

    const { data, error } = await c.from(GOALS).update(row)
      .eq('id', g.id).eq('updated_at', expected).select('id,updated_at');
    if (error) return { ok: false, refused: false, error: goalsWhy(error.message) };
    if (!data || !data.length)
      return { ok: false, refused: true, error: 'changed on another device since this page read it' };
    return { ok: true, refused: false, error: null, stamp: data[0].updated_at };
  }

  /* Conditioned the same way, and with the one distinction that costs a
     second round trip and is worth it: a delete that removed nothing
     because the goal had ALREADY GONE is the outcome the caller wanted,
     while a delete that removed nothing because the stamp moved is a
     refusal. Reported identically, a lost delete looks like a success. */
  async function goalsRemove(id, expected){
    const c = await client(); if (!c) return { ok: false, refused: false, error: 'offline' };
    let q = c.from(GOALS).delete().eq('id', String(id));
    if (expected) q = q.eq('updated_at', expected);
    const { data, error } = await q.select('id');
    if (error) return { ok: false, refused: false, error: goalsWhy(error.message) };
    if (data && data.length) return { ok: true, refused: false, error: null, already: false };

    const { data: still, error: e2 } = await c.from(GOALS)
      .select('id').eq('id', String(id)).maybeSingle();
    if (e2) return { ok: false, refused: false, error: goalsWhy(e2.message) };
    if (!still) return { ok: true, refused: false, error: null, already: true };
    return { ok: false, refused: true, error: 'changed on another device since this page read it' };
  }

  async function goalsCurrency(cur){
    const c = await client(); if (!c) throw new Error('offline');
    const { error } = await c.from(GPREFS).upsert(
      { cur: String(cur || 'Rs'), updated_at: new Date().toISOString() },
      { onConflict: 'owner' });
    if (error) throw new Error(goalsWhy(error.message));
    return true;
  }

  /* The step-3 shape, from the first line rather than retrofitted.

     The payload carries the row, so a caller can patch one goal in memory
     for no egress at all. A DELETE carries only the id, which is all a
     removal needs. Anything the payload cannot describe is handed over as
     unusable, and the caller refetches rather than quietly skipping it.

     Returns a teardown, because a channel nobody closes is half the bill. */
  async function goalsSubscribe(fn){
    const c = await client(); if (!c) return null;
    const ch = c.channel('goals_live')
      .on('postgres_changes', { event: '*', schema: 'public', table: GOALS }, p => {
        const row = p && p.new && Object.keys(p.new).length ? p.new : null;
        fn({ type: p && p.eventType, row: row,
             id: (p && p.old && p.old.id) || (row && row.id), usable: !!row });
      })
      .subscribe(status => fn({ type: 'status', status: status }));
    return () => { try { c.removeChannel(ch); } catch (e) {} };
  }


  /* ------------------------------------------- Project Update: projects

     The Excel browser's projects, synced. Two tables and three reads, and
     the whole point of the shape is WHICH READ RUNS WHEN.

     Measured on four real workbooks before any of this existed:

       every sheet of every project     776 kB      88 kB on the wire
       one card on the project list     165 B      141 B on the wire

     So puProjects() - the list - must never name the payload column, and
     puPayload() is the only function in this file that does. The gap
     between those two reads is 325x today and grows every month, because
     the tool keeps every upload as history and the cards never do.

     wh24Load used to say select('*') and it cost a gigabyte in a day. The
     column lists below are not an optimisation; they are the feature. */
  const PU_PROJ = 'pu_projects', PU_REP = 'pu_reports';

  /* Everything a project card draws, and nothing else. No join to reports:
     the counts and the percentage are columns, written at upload time. */
  const PU_PROJ_COLS = ['id','name','client','created_at','updated_at',
                        'n_files','n_sheets','n_rows','pct'].join(',');
  /* A project page: which sheets exist and what their tiles say. Still no
     payload - and `sites` only when the MOD panel asks for it. */
  const PU_REP_META  = ['id','project_id','file','sheet','uploaded',
                        'n_rows','n_cols','kind','pct','n_done','items','short'].join(',');

  async function puProjects(){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(PU_PROJ).select(PU_PROJ_COLS)
      .order('updated_at', { ascending: false });
    if (error) return { rows: [], error:
      /does not exist|schema cache|could not find the table/i.test(error.message)
        ? 'Projects are not switched on yet – run migration 047.'
      : error.message };
    return { rows: data || [], error: null };
  }

  /* The report list for one project. Metadata only; opening a SHEET is a
     separate call, because one sheet measured 141 kB on its own. */
  async function puReports(projectId){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(PU_REP).select(PU_REP_META)
      .eq('project_id', projectId)
      .order('uploaded', { ascending: false });
    if (error) return { rows: [], error: error.message };
    return { rows: data || [], error: null };
  }

  /* THE LAZY FETCH. The only read in db.js that names `payload`, by one id
     at a time. If a caller ever needs many at once, it still comes through
     here and the cost is visible at the call site rather than hidden in a
     list. */
  async function puPayload(reportId){
    const c = await client(); if (!c) return { payload: null, error: 'offline' };
    const { data, error } = await c.from(PU_REP).select('id,payload')
      .eq('id', reportId).maybeSingle();
    if (error) return { payload: null, error: error.message };
    return { payload: data ? data.payload : null, error: null };
  }

  /* The site harvest the MOD panel reads - its own call, because it is
     2.7 kB and the project page is 428 B without it. */
  async function puSites(projectId){
    const c = await client(); if (!c) return { sites: null, error: 'offline' };
    const { data, error } = await c.from(PU_PROJ).select('id,sites')
      .eq('id', projectId).maybeSingle();
    if (error) return { sites: null, error: error.message };
    return { sites: data ? data.sites : null, error: null };
  }

  async function puSaveProject(p){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const row = { id: p.id, name: p.name, client: p.client || '',
      updated_at: new Date().toISOString(), created_by: s.user.id,
      n_files: p.n_files | 0, n_sheets: p.n_sheets | 0, n_rows: p.n_rows | 0,
      pct: p.pct == null ? null : (p.pct | 0), sites: p.sites || {} };
    if (p.created_at) row.created_at = p.created_at;
    const { error } = await c.from(PU_PROJ).upsert(row, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    return true;
  }

  async function puSaveReport(r){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const { error } = await c.from(PU_REP).upsert({
      id: r.id, project_id: r.project_id, file: r.file, sheet: r.sheet,
      uploaded: new Date(r.uploaded || Date.now()).toISOString(),
      n_rows: r.n_rows | 0, n_cols: r.n_cols | 0,
      kind: r.kind || 'list',
      pct: r.pct == null ? null : (r.pct | 0),
      n_done: r.n_done == null ? null : (r.n_done | 0),
      items: r.items == null ? null : (r.items | 0),
      short: r.short == null ? null : (r.short | 0),
      payload: r.payload || {}
    }, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    return true;
  }

  async function puDeleteProject(id){
    const c = await client(); if (!c) throw new Error('Not connected.');
    /* pu_reports cascades on the foreign key, so the sheets go with it */
    const { error } = await c.from(PU_PROJ).delete().eq('id', id);
    if (error) throw new Error(error.message);
    return true;
  }

  async function puDeleteReports(ids){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const keep = (ids || []).filter(Boolean);
    if (!keep.length) return true;
    const { error } = await c.from(PU_REP).delete().in('id', keep);
    if (error) throw new Error(error.message);
    return true;
  }

  /* pu_projects ONLY. Never pu_reports - a report row carries the payload,
     postgres_changes ships the whole row, and Supabase drops oversized
     payloads without telling anybody. A subscription that silently stops
     delivering is worse than no subscription, because the tool looks like
     it is listening. Migration 047 says the same thing beside the
     publication. */
  async function puSubscribe(fn){
    const c = await client(); if (!c) return null;
    return liveChannel(
      (hit, status) => c.channel('pu_projects_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: PU_PROJ }, hit)
        .subscribe(status),
      fn);
  }

  async function listTodos(){
    const cached = async () => (await cacheGet(TODO_CACHE)) || [];
    const c = await client();
    if (!c) return { items: await cached(),
      error: configured() ? 'Could not reach Supabase.'
                          : 'Not syncing - the anon key is missing from tools/_lib/supabase-config.js.' };
    /* THE SOFT-DELETE FILTER. This is the single read path in the tool, and
       the whole safety of soft delete rests on this one clause: without it
       a removed task comes back looking live.

       The fallback is for a database where 045 has not been run yet. It
       retries WITHOUT the column rather than failing, because the tool
       worked before the column existed and must keep working - but it only
       does so when the error is specifically about deleted_at, never as a
       blanket catch that would also swallow a real failure. */
    const sel = (withDeleted) => {
      let q = c.from('todos')
        .select('id,title,note,due,done,done_at,created_at' + (withDeleted ? ',deleted_at' : ''));
      if (withDeleted) q = q.is('deleted_at', null);
      return q.order('done', { ascending: true })
              .order('due', { ascending: true, nullsFirst: false })
              .order('created_at', { ascending: true });
    };
    let { data, error } = await sel(true);
    if (error && /deleted_at/i.test(error.message || '')){
      console.warn('todos.deleted_at is missing - run supabase/045_todos_soft_delete.sql. Reading without it.');
      ({ data, error } = await sel(false));
    }
    if (error){
      console.warn('Todo read failed, using the cached list:', error.message);
      const missing = /schema cache|does not exist/i.test(error.message);
      return { items: await cached(),
        error: missing ? 'The todos table does not exist yet - run supabase/004_todos.sql in the SQL Editor.'
                       : error.message };
    }
    await cacheSet(TODO_CACHE, data || []);
    return { items: data || [], error: null };
  }

  async function addTodo(t){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - adding writes to the shared list.');
    const row = { title: t.title, note: t.note || null, due: t.due || null,
                  updated_at: new Date().toISOString(), updated_by: s.user.id };
    const { data, error } = await c.from('todos').insert(row).select().single();
    if (error) throw new Error(error.message);
    return data;
  }

  /* Change a job that is already on the list. Only the three things a person
     types - what it is, the note, and when it is due. */
  async function updateTodo(id, t){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - the list is shared.');
    const row = { title: t.title, note: t.note || null, due: t.due || null,
                  updated_at: new Date().toISOString(), updated_by: s.user.id };
    const { data, error } = await c.from('todos').update(row).eq('id', id).select().single();
    if (error) throw new Error(error.message);
    return data;
  }

  async function setTodoDone(id, done){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - ticking off writes to the shared list.');
    const { error } = await c.from('todos').update({
      done: !!done, done_at: done ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(), updated_by: s.user.id
    }).eq('id', id);
    if (error) throw new Error(error.message);
  }

  /* ---------------------------------------------- removing, reversibly

     SOFT DELETE. removeTodo stamps deleted_at; it does not delete anything.
     restoreTodo clears it. listTodos filters on it, and that filter is the
     whole risk of this design - a read that forgets it shows a removed task
     as a live one, which is worse than losing it. There is exactly ONE read
     path, right above, and a test asserts it carries the filter.

     The steps need no handling: they are lines inside the note on this same
     row, so they travel with it and nothing is ever orphaned.

     RLS IS NOT CHECKED HERE and cannot be from the client. If the policy
     refuses the write, Supabase returns an error and the caller shows it -
     the row stays and the page says why. Nothing leaves the list until the
     database agrees. */
  const NO_COLUMN = e => /deleted_at/i.test(e || '') &&
                         /(does not exist|schema cache|column)/i.test(e || '');

  async function removeTodo(id){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - removing writes to the shared list.');
    const { error } = await c.from('todos').update({
      deleted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(), updated_by: s.user.id
    }).eq('id', id);
    /* IT MUST FAIL LOUDLY RATHER THAN FALL BACK TO A DELETE. If 045 has not
       been run the column is missing, and quietly hard-deleting instead
       would reintroduce exactly the data loss this replaced - with the user
       believing there was an undo. */
    if (error) throw new Error(NO_COLUMN(error.message)
      ? 'Removing needs migration 045 - run supabase/045_todos_soft_delete.sql in the SQL Editor. Nothing was deleted.'
      : error.message);
  }

  async function restoreTodo(id){
    const c = await client();
    if (!c) throw noClient();
    const s = await session();
    if (!s) throw new Error('Sign in first - the list is shared.');
    const { error } = await c.from('todos').update({
      deleted_at: null,
      updated_at: new Date().toISOString(), updated_by: s.user.id
    }).eq('id', id);
    if (error) throw new Error(NO_COLUMN(error.message)
      ? 'Restoring needs migration 045 - run supabase/045_todos_soft_delete.sql in the SQL Editor.'
      : error.message);
  }

  /* What is in the bin. Newest removal first, because the one you want back
     is almost always the one you just removed. */
  async function listRemovedTodos(){
    const c = await client(); if (!c) return [];
    const { data, error } = await c.from('todos')
      .select('id,title,note,due,done,done_at,created_at,deleted_at')
      .not('deleted_at', 'is', null)
      .order('deleted_at', { ascending: false });
    if (error){
      if (NO_COLUMN(error.message)) return [];   /* 045 unrun: nothing is removed */
      throw new Error(error.message);
    }
    return data || [];
  }

  /* THE SWEEP, AND THE ONE THING IT MUST NEVER DO.

     Rows removed more than `days` ago are hard-deleted - but ONLY where
     done = false. A completed task that was removed stays soft-deleted and
     restorable for ever.

     That asymmetry is deliberate and is not an oversight to be tidied away:
     completed work is a permanent record, and "what did I finish last
     August" is a question worth answering next year. THE ARCHIVE THEREFORE
     GROWS WITHOUT BOUND, BY DESIGN. At a few hundred rows a year that costs
     nothing and buys a history.

     .eq('done', false) is the load-bearing clause. todo.test.js asserts no
     completed row is ever selected, at any age. */
  async function purgeRemoved(days){
    const c = await client(); if (!c) return { purged: 0 };
    const s = await session(); if (!s) return { purged: 0 };
    const cutoff = new Date(Date.now() - (days || 30) * 86400000).toISOString();
    const { data, error } = await c.from('todos')
      .delete()
      .eq('done', false)                 /* NEVER a completed task */
      .not('deleted_at', 'is', null)
      .lt('deleted_at', cutoff)
      .select('id');
    if (error){
      if (NO_COLUMN(error.message)) return { purged: 0 };
      console.warn('Purge of removed tasks failed:', error.message);
      return { purged: 0, error: error.message };
    }
    return { purged: (data || []).length };
  }

  async function subscribeTodos(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('todos')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todos' }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------------------------ ESN

     One table and one private storage bucket. The tool never speaks to either
     directly - this is the only file that does, so there is one place to look
     when a screenshot goes missing. */
  const ESN = 'esn_records', BUCKET = 'esn';

  async function esnList(limit){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(ESN).select('*')
      .order('created_at', { ascending: false }).limit(limit || 500);
    if (error) return { rows: [], error: error.message };
    return { rows: data || [], error: null };
  }

  /* Images go to storage under the site they belong to, named by when they
     arrived, so two people filing the same site never overwrite each other. */
  async function esnUpload(siteId, kind, blob, ext){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const safe = String(siteId || 'unknown').toUpperCase().replace(/[^A-Z0-9_-]+/g, '') || 'UNKNOWN';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const path = safe + '/' + stamp + '-' + kind + '.' + (ext || 'webp');
    const { error } = await c.storage.from(BUCKET).upload(path, blob, {
      contentType: blob.type || 'image/webp', upsert: false });
    if (error) throw new Error(error.message);
    return path;
  }

  /* The bucket is private, so a path is not a URL. These are short-lived links
     asked for at the moment something is shown or exported. */
  async function esnLink(path, seconds){
    const c = await client(); if (!c || !path) return null;
    const { data, error } = await c.storage.from(BUCKET)
      .createSignedUrl(path, seconds || 3600);
    return error ? null : (data ? data.signedUrl : null);
  }

  async function esnSave(rec){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const row = {
      site_id: rec.siteId, site_name: rec.siteName || null,
      run_om: !!rec.runOm,
      esn_photo: rec.esnPhoto || null, esn_full: rec.esnFull || null,
      om_ip_photo: rec.omIpPhoto || null,
      cards: rec.cards || [], note: rec.note || null,
      umpt_password: rec.umptPassword || null,
      created_by: s.user.id, created_email: s.user.email || null
    };
    const q = rec.id
      ? c.from(ESN).update(row).eq('id', rec.id).select().single()
      : c.from(ESN).insert(row).select().single();
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  }

  /* The row and its pictures go together. The pictures first: a row deleted
     with its images left behind is storage nobody can find again, and nobody
     would ever notice. If the images refuse, the row stays too, so the record
     still points at them and it can be tried again. */
  async function esnDelete(id, paths){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const keep = (paths || []).filter(Boolean);
    if (keep.length){
      const { error: se } = await c.storage.from(BUCKET).remove(keep);
      if (se) throw new Error(se.message);
    }
    const { error } = await c.from(ESN).delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async function esnSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('esn_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: ESN }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------- Austin SWAP materials

     The same shape as the ESN pair above: one table, one private bucket, and
     this is the only file that speaks to either. A record is one visit to a
     swap - the two towers, which of them is coming down, and everything taken
     off - so the materials are a list inside the row rather than a table of
     their own: a material line means nothing without the swap it came off. */
  const SWAP = 'swap_records', SWBUCKET = 'swap';

  async function swapList(limit){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(SWAP).select('*')
      .order('created_at', { ascending: false }).limit(limit || 500);
    if (error) return { rows: [], error:
      /does not exist|schema cache|could not find the table/i.test(error.message)
        ? 'The swap list is not switched on yet – run migration 030.'
      : error.message };
    return { rows: data || [], error: null };
  }

  /* Filed under the swap they came off and named by when they arrived, so two
     people at the same swap never overwrite each other's pictures. */
  async function swapUpload(siteId, kind, blob, ext){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const safe = String(siteId || 'unknown').toUpperCase().replace(/[^A-Z0-9_-]+/g, '') || 'UNKNOWN';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rnd = Math.random().toString(36).slice(2, 7);
    const path = safe + '/' + stamp + '-' + rnd + '-' + (kind || 'sn') + '.' + (ext || 'webp');
    const { error } = await c.storage.from(SWBUCKET).upload(path, blob, {
      contentType: blob.type || 'image/webp', upsert: false });
    if (error) throw new Error(error.message);
    return path;
  }

  async function swapLink(path, seconds){
    const c = await client(); if (!c || !path) return null;
    const { data, error } = await c.storage.from(SWBUCKET)
      .createSignedUrl(path, seconds || 3600);
    return error ? null : (data ? data.signedUrl : null);
  }

  async function swapSave(rec){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const row = {
      airtel_site: rec.airtelSite || null, airtel_name: rec.airtelName || null,
      dialog_site: rec.dialogSite || null, dialog_name: rec.dialogName || null,
      removed: rec.removed || 'airtel',
      visited_on: rec.visitedOn || null,
      team: rec.team || null,
      items: rec.items || [],
      note: rec.note || null,
      created_by: s.user.id,
      created_name: rec.createdName || null
    };
    const q = rec.id
      ? c.from(SWAP).update(row).eq('id', rec.id).select().single()
      : c.from(SWAP).insert(row).select().single();
    const { data, error } = await q;
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'That record is not yours to change.' : error.message);
    return data;
  }

  /* The pictures first, then the row - a row deleted with its images left
     behind is storage nobody can find again. */
  async function swapDelete(id, paths){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const keep = (paths || []).filter(Boolean);
    if (keep.length){
      const { error: se } = await c.storage.from(SWBUCKET).remove(keep);
      if (se) throw new Error(se.message);
    }
    const { error } = await c.from(SWAP).delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  /* One line off a sheet rather than the whole sheet: the record stays and is
     rewritten without it, so only its pictures need clearing away. Told apart
     from swapDelete because nothing here touches the row. */
  async function swapDropFiles(paths){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const keep = (paths || []).filter(Boolean);
    if (!keep.length) return;
    const { error } = await c.storage.from(SWBUCKET).remove(keep);
    if (error) throw new Error(error.message);
  }

  async function swapSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('swap_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: SWAP }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------------ Tooway Warehouse

     Reads are plain selects behind may_read('tool:warehouse'). Saving a note
     is ONE rpc - wh_inbound / wh_outbound - so the note number, every stock
     move and every drum reading land together or not at all. The server
     rechecks everything the page checks, so two people saving at once cannot
     take the same number and a drum cannot be cut past its lower reading.
     Migration: supabase/048_tooway_warehouse.sql. */
  const WH_OFF = 'Tooway Warehouse is not switched on yet – run the warehouse migration.';
  function whErr(e){
    const m = (e && e.message) || String(e);
    return /does not exist|schema cache|could not find the (table|function)/i.test(m) ? WH_OFF
         : /jwt|not authenticated/i.test(m) ? 'Your sign-in has run out. Reload the page and sign in again.'
         : /row-level security|permission|not allowed/i.test(m) ? 'This account cannot change the warehouse.'
         : m;
  }
  async function whAll(c, table, order){
    const PAGE = 1000; let from = 0, out = [];
    for(;;){
      const { data, error } = await c.from(table).select('*').order(order).range(from, from + PAGE - 1);
      if (error) throw error;
      out = out.concat(data || []);
      if (!data || data.length < PAGE) break;
      from += PAGE;
    }
    return out;
  }
  async function whLoad(){
    const c = await client(); if (!c) return { error: noClient().message };
    try {
      /* ONE LIST, FIVE KINDS, since 059. It replaced wh_projects,
         wh_parties, wh_sources and wh_vendors, which were four tables of
         one column each that had already started to drift apart. A page
         that is missing a lookup list still works, so a table that is
         not there yet must not stop the whole load. */
      /* THE CATCH SAYS WHICH ONE IT WAS. A page missing a lookup list
         still works, so this read is allowed to fail - but .catch(() =>
         [])  made a refused read and an empty table the same answer,
         and the page then showed every list as empty with nothing
         saying why. That reads exactly like a warehouse nobody has
         filled in yet. The list is still empty either way; the
         difference is that the page can now say so. */
      let lookupError = null;
      const [notes, items, lines, materials, lookups] = await Promise.all([
        whAll(c, 'wh_notes', 'id'), whAll(c, 'wh_items', 'id'), whAll(c, 'wh_lines', 'id'),
        whAll(c, 'wh_materials', 'code'),
        whAll(c, 'wh_lookups', 'name').catch(e => { lookupError = whErr(e); return []; })]);
      return { notes, items, lines, materials, lookups, lookupError, error: null };
    } catch(e){ return { error: whErr(e) }; }
  }
  async function whRpc(fn, args){
    const c = await client(); if (!c) throw noClient();
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const { data, error } = await c.rpc(fn, args);
    if (error) throw new Error(whErr(error));
    return data;
  }
  const whInbound  = p => whRpc('wh_inbound',  { p });
  const whOutbound = p => whRpc('wh_outbound', { p });
  const whNext     = k => whRpc('wh_next',     { k });     /* 'DMY' gives the next dummy SN */
  async function whWrite(q){ const { error } = await q; if (error) throw new Error(whErr(error)); }
  async function whSetSN(id, sn){ const c = await client(); if (!c) throw noClient();
    return whWrite(c.from('wh_items').update({ sn }).eq('id', id)); }
  async function whRename(code, name){ const c = await client(); if (!c) throw noClient();
    return whWrite(c.from('wh_items').update({ name }).eq('code', code).eq('is_new', true)); }
  async function whPin(code, pinned){ const c = await client(); if (!c) throw noClient();
    return whWrite(c.from('wh_materials').upsert({ code, pinned }, { onConflict: 'code' })); }
  async function whMin(code, min_qty){ const c = await client(); if (!c) throw noClient();
    return whWrite(c.from('wh_materials').upsert({ code, min_qty }, { onConflict: 'code' })); }
  /* ONE ADD FUNCTION for all five lists. kind is one of project, party,
     source, vendor, location. Five bespoke versions of this is five
     chances to behave differently. */
  async function whAddLookup(kind, name){ const c = await client(); if (!c) throw noClient();
    name = String(name == null ? '' : name).trim(); if (!name) return;
    return whWrite(c.from('wh_lookups').upsert({ kind, name },
      { onConflict: 'kind,name', ignoreDuplicates: true })); }
  /* Owner only (materials_write is is_owner()). Puts the code on Material
     Codes, then clears the "new" flag on every warehouse item carrying it. */
  async function whAddMaterial(code, descr, type){
    const c = await client(); if (!c) throw noClient();
    await whWrite(c.from('materials').upsert({ code, descr, type }, { onConflict: 'code' }));
    return whWrite(c.from('wh_items').update({ is_new: false }).eq('code', code));
  }
  /* Deleting a note UNDOES it: the stock it moved goes back, and that and
     the delete are one transaction. One rpc, because half an undo is worse
     than none. The server refuses by name - which item, which note - so the
     page can say why rather than just "failed". Migration:
     supabase/050_warehouse_delete_edit.sql. */
  const whDeleteNote = id => whRpc('wh_delete_note', { p_id: id });
  const whDeleteItem = id => whRpc('wh_delete_item', { p_id: id });
  /* one line off a note, undone exactly as deleting the note would undo it */
  const whDeleteLine = lineId => whRpc('wh_delete_line', { p_line_id: lineId });
  /* correcting one item. Words always; quantity and readings only while it
     is still here and has never gone out - the note is the record of what
     was sent, and the server says so by name when it refuses. */
  const whUpdateItem = p => whRpc('wh_update_item', { p });
  /* the words on a note, never its stock */
  const whUpdateNote = p => whRpc('wh_update_note', { p });
  /* Material coming back from a site, filed AGAINST the outbound note that
     sent it - so the link needs no matching and cannot be got wrong. The
     server flips the original row rather than booking a second one in,
     which is what an SRN used to do. Migration 055. */
  const whReturn = p => whRpc('wh_return', { p });
  /* 069: the whole note at once - header, changed rows, removed rows
     and new ones - settled in one transaction by the functions that
     already own each job. */
  const whReconcile = p => whRpc('wh_reconcile', { p });
  /* 072: correct a code once and every item carrying it follows. */
  const whFixCode  = p => whRpc('wh_fix_code',  { p });
  /* 073: tick off a direct issue once its paperwork is found. */
  const whMarkReconciled = p => whRpc('wh_mark_reconciled', { p });
  /* 074: take a wrong value off a pick list, if nothing holds it. */
  const whDeleteLookup = p => whRpc('wh_delete_lookup', { p });
  const whRenameLookup = p => whRpc('wh_rename_lookup', { p });
  async function whSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('wh_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'wh_items' }, hit)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'wh_notes' }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------ WH24 Material Checker

     Two tables, because two different people write them: wh24_tickets is
     what WorkHub24 says, rewritten by the owner's sync; wh24_marks is the
     day the team actually collected, and a sync never touches it. The page
     reads both and the mark wins. See supabase/036_wh24.sql. */
  const WH24T = 'wh24_tickets', WH24M = 'wh24_marks';
  /* Exactly what wh24_tickets has after 036, 037 and 039 - the fallback set
     for a database that has not had 042 yet. Kept here rather than discovered,
     because a probe on an empty table returns no keys and would answer the
     question wrong in precisely the case it matters. */
  const WH24T_COLS = ['id', 'stream', 'site', 'site_name', 'wo', 'reservation',
    'phase', 'workflow', 'stage', 'team', 'status', 'wh_created_at', 'wh_updated_at',
    'done_at', 'wh_collected_at', 'timeline', 'lines', 'gins', 'synced_at'];
  /* A MISSING COLUMN IS NOT A MISSING TABLE, and saying so cost a working
     tool an afternoon. PostgREST words both with "schema cache":

       Could not find the table 'public.wh24_tickets' in the schema cache
       Could not find the 'confirmations' column of 'wh24_tickets' in the
         schema cache

     The old test matched the second and reported "run migration 036", while
     the page behind the dialog was reading 384 rows out of that very table.
     That is the bug class: a check that answers a question it was not asked.
     The column case now names the column, so the next one reads as what it
     is - code ahead of its migration, not a database that is not there. */
  const wh24Why = m => {
    const col = /could not find the '([a-z_0-9]+)' column/i.exec(String(m));
    if (col) return 'The database has no "' + col[1] + '" column yet – this page is ' +
                    'ahead of its migration. Run supabase/042_wh24_facts.sql.';
    return wh24Why2(m);
  };
  const wh24Why2 = m =>
      /could not find the table|relation .* does not exist/i.test(m)
        ? 'WH24 Material Checker is not switched on yet – run migration 036.'
    : /jwt|not authenticated/i.test(m)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
    : /fetch|network|failed to|timeout/i.test(m)
        ? 'No connection just now. Try again in a moment.'
    : m;

  /* ---- WHAT THE LIST ACTUALLY NEEDS ----

     select('*') pulled every row with timeline, lines, gins and site_lines
     along for the ride, on every page load, and PostgREST is ~97% of this
     project's egress.

     Of the four jsonb columns the list reads ONE. `lines` gives the item
     and serial counts on each waiting row, so it stays. timeline, gins and
     site_lines are opened-ticket and sync material: nothing on the list
     touches them.

     THE DANGER IN AN EXPLICIT LIST is a column added later that nobody adds
     here - it would arrive undefined and read as absent, which is this
     project's whole catalogue of silent failures in one move. So
     WH24_HEAVY is the list that is EXCLUDED, the narrow set is derived from
     it, and db.schema.test.js fails if the table grows a column that is in
     neither. A new column joins the narrow read by default; leaving it out
     has to be deliberate. */
  const WH24_HEAVY = ['timeline', 'gins', 'site_lines'];
  const WH24_LIST = [
    'confirmations','confirmed_on','docs_failed','done_at','grn','id',
    'initiation_status','initiation_status_a','initiation_status_b','lines',
    'notes','order_no','phase','prev_state','removed','reservation','site',
    'site_name','stage','state','status','status_agree','status_from','stream',
    'synced_at','team','title','unattributed','wh_collected_at',
    'wh_created_at','wh_updated_at','wo','workflow'
  ].join(',');

  /* EVERY COLUMN, ON EVERY READ - withdrawn narrow read, 26 October.

     The narrow list above shipped on the plan that `gins` would be fetched
     when a ticket was opened. That fetch was never built, and `gins` is
     where the stored document paths live: docsBox reads `t.gins`, finds
     undefined, falls through `|| []` and returns an empty string. So every
     opened ticket rendered its material lines, its GIN reservation and its
     GI number with NO Download button, while 617 verified PDFs sat in the
     bucket. Silent, and the same shape as every other failure in this file:
     an absent column reading as an absent feature.

     The egress is accepted: ~1.28 MB a load. The realtime change removed
     the 882 MB multiplier, and that was the cost that mattered.

     opts.full is still accepted and still means what it meant - the sync
     carries documents forward from the rows already stored, `had` is built
     from t.gins, and running the sync against a narrow read would quietly
     drop every attachment the card still has. It no longer changes the
     read, because the page needs those columns too.

     WH24_LIST and WH24_HEAVY are kept, with their guard in
     db.schema.test.js: the heavy/light split is the groundwork for the
     opened-ticket fetch whenever it is built, and the guard still forces a
     decision about any column a later migration adds. Do not reinstate the
     narrow read here without the fetch that feeds the documents - that is
     the whole bug. */
  async function wh24Load(opts){
    const cols = '*';
    const c = await client(); if (!c) return { tickets: [], marks: {}, error: 'offline' };

    /* ONE IMPLEMENTATION OF THE MARKS KEY. It used to be inline at the end
       of this function, and the gate below needs it too; a second copy is
       how (ticket_id, stream) would quietly become (ticket_id) again in one
       of them. The comment that was here has moved down to it. */
    const marksOf = async () => {
      const { data: m, error: me } = await c.from(WH24M).select('*');
      if (me) return { marks: {}, error: wh24Why(me.message) };
      /* Keyed on (ticket_id, stream), which is what the table's primary key
         has been since 039. Keyed on the ticket alone, a PH2 card's two
         vendor streams share one entry and whichever row loaded second
         silently wins - so collecting Advantis would show ACE as collected
         too. The key is built here the same way W.key builds it. */
      const marks = {};
      (m || []).forEach(r => { marks[String(r.ticket_id) + '|' + (r.stream || '')] = r; });
      return { marks, error: null };
    };

    /* THE COMPARISON BEFORE THE COST, for the reconcile only.
       wh24Load reads '*' over two pages - 1,308 kB measured - and the
       reconcile ran it on every tab show, every reconnect and every
       fifteen minutes: 178 full walks a day, nearly all of them returning
       what was already on screen.

       WHY (count, max(synced_at)) IS EXACT HERE. wh24Publish is the only
       writer of this table, and it stamps synced_at on every row of every
       chunk from one hoisted value - so no write can land without moving
       the maximum. There are no deletes; a removal is the 'removed'
       column, which is an update, which is stamped. A row added or taken
       away moves the count. PostgREST returns the newest row and the exact
       count in ONE request of about a hundred bytes.

       THE ONE HOLE, named rather than hidden: the stamp is the publishing
       browser's clock, not the server's. Two devices publishing with
       skewed clocks could write an older stamp than the current maximum
       and leave both the maximum and the count unmoved. wh24Publish is
       owner-only and driven by the WorkHub24 bookmark from one browser at
       a time, so this needs a second publishing machine to matter. If that
       ever becomes true, the exact version is a server-side digest behind
       an rpc, not a cleverer timestamp.

       Marks are still read in full every time. They are one row, the
       render depends on them, and a gate there would buy nothing. */
    if (opts && opts.since && opts.since.stamp && opts.since.n > 0){
      const probe = await c.from(WH24T).select('synced_at', { count: 'exact' })
        .order('synced_at', { ascending: false }).limit(1);
      const top = probe.data && probe.data[0];
      if (!probe.error && probe.count === opts.since.n &&
          top && top.synced_at === opts.since.stamp){
        const mm = await marksOf();
        /* tickets: null means "nothing moved, keep the ones you have". Not
           [] - that would blank the list, which is the failure this whole
           change is meant to avoid being worth risking. */
        return { tickets: null, marks: mm.marks, error: mm.error, unchanged: true };
      }
    }

    const PAGE = 500; let from = 0, tickets = [];
    for(;;){
      const { data, error } = await c.from(WH24T).select(cols)
        .order('id', { ascending: false }).range(from, from + PAGE - 1);
      if (error) return { tickets: [], marks: {}, error: wh24Why(error.message) };
      tickets = tickets.concat(data || []);
      if (!data || data.length < PAGE) break;
      from += PAGE;
    }
    const mm = await marksOf();
    if (mm.error) return { tickets, marks: {}, error: mm.error };
    return { tickets, marks: mm.marks, error: null };
  }

  /* Only the tickets that changed - the page works out which - in chunks,
     because a ticket with sixty serials is a few kilobytes of JSON and a
     hundred of them in one request is more than PostgREST will take. */
  async function wh24Publish(rows, onProgress){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const CHUNK = 40;
    /* ONE STAMP FOR THE WHOLE PUBLISH, hoisted out of the chunk loop where it
       used to be. A 696-row sync goes out in eighteen requests and used to
       write eighteen different synced_at values for what is one event, so
       nothing downstream could tell "these rows were written together" from
       "these rows were written one after another over a minute".

       The notification feed needs exactly that: rows sharing a stamp are one
       publish, and counting them is how it knows a mass republish happened
       and collapses it to a line instead of burying a week of real changes
       under 696 of them. Identical stamps, so plain equality groups them -
       no column recording the batch size and no migration to add one. */
    const stamp = new Date().toISOString();
    for (let i = 0; i < rows.length; i += CHUNK){
      /* stream SET, not defaulted. A column default only applies when the
         column is left out of the insert, and a row that leaves it out cannot
         satisfy an (id, stream) conflict target either - which is the error
         039 produced the moment it landed. '' is the single-stream value that
         PH1 and Bulk carry. */
      const part = rows.slice(i, i + CHUNK).map(r => ({
        ...r, stream: r.stream == null ? '' : String(r.stream),
        synced_at: stamp }));
      /* the key 039 made: (id, stream). 'id' alone no longer resolves. */
      let { error } = await c.from(WH24T).upsert(part, { onConflict: 'id,stream' });
      /* THE ROW MODEL MAY BE AHEAD OF THE SCHEMA, and that must not stop a
         sync. The widening added fourteen facts to a row - the note count,
         the confirmation dates, the two Bulk status columns and the rest -
         before there were columns to put them in, and PostgREST refuses the
         WHOLE upsert over one unknown key. The result was a tool that could
         read 384 rows and not write one.

         So: drop what the table cannot take, write what it can, and say so
         once. The facts that are dropped are all DERIVED - every one of them
         is recomputed from timeline, gins and phase on the next load - so
         what is lost is a little speed, not a fact. Nothing that only the
         sync knows is in that list.

         When 042 has been run this branch never fires again, with no flag to
         set and no second code path to keep in step. */
      if (error && /could not find the '[a-z_0-9]+' column/i.test(error.message)) {
        const lean = part.map(r => {
          const o = {};
          WH24T_COLS.forEach(k => { if (k in r) o[k] = r[k]; });
          return o;
        });
        const retry = await c.from(WH24T).upsert(lean, { onConflict: 'id,stream' });
        error = retry.error;
        if (!error && !wh24Publish.said) {
          wh24Publish.said = true;
          try { console.warn('wh24: the database is behind this page - ' +
            'run supabase/042_wh24_facts.sql to keep the per-row detail. ' +
            'Everything else published normally.'); } catch (e) {}
        }
      }
      if (error) throw new Error(/row-level security|permission/i.test(error.message)
        ? 'Only Sithara can sync from WorkHub24.' : wh24Why(error.message));
      if (onProgress) onProgress(Math.min(i + CHUNK, rows.length), rows.length);
    }
    /* THE STAMP COMES BACK, not just the count. Nothing read the count,
       and the stamp is the one thing the caller cannot work out for
       itself: it is made in here, every written row carries it, and it is
       what ties a run's record to the movements the trigger logged under
       it. An object, not a bare string, so the two are not mistaken for
       one another. (094) */
    return { rows: rows.length, at: stamp };
  }

  /* The day it was collected, by whom, and a note. An empty date is "not
     collected after all", and the count starts again. */
  async function wh24Mark(ticketId, mark, stream){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    /* Same shape of bug as the publish, and it would have waited until
       somebody pressed Collected at the counter to show itself. stream is set
       explicitly for the same reason: a default cannot satisfy a conflict
       target the row does not mention. */
    const row = { ticket_id: Number(ticketId),
                  stream: stream == null ? ((mark && mark.stream) || '') : String(stream),
                  collected_on: mark.collected_on || null,
                  collected_by: mark.collected_by || null,
                  note: mark.note || null };
    const { data, error } = await c.from(WH24M).upsert(row, { onConflict: 'ticket_id,stream' }).select().single();
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'This account cannot mark tickets collected.' : wh24Why(error.message));
    return data;
  }

  /* When WorkHub was last ASKED, which is not when a ticket last changed. A
     sync that finds nothing writes no rows, so synced_at does not move and the
     header cannot tell "checked a minute ago" from "nobody has synced today".
     One row, migration 038. Null all round until that is run, and the page
     draws what it has - the tool must not break waiting for a migration. */
  const WH24S = 'wh24_sync';
  async function wh24Checked(){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.from(WH24S).select('*').eq('id', 1).maybeSingle();
    if (error) return null;                       /* 038 not run yet: say nothing */
    return data || null;
  }
  /* Written on every sync, including one that changes nothing - that is the
     whole reason it exists. published_at only moves when something did. */
  async function wh24NoteCheck(info){
    const c = await client(); if (!c) return null;
    const s = await session(); if (!s) return null;
    const row = { id: 1, checked_at: new Date().toISOString(),
                  tickets: info && info.tickets != null ? info.tickets : null,
                  changed: info && info.changed != null ? info.changed : null,
                  checked_by: (info && info.by) || null };
    if (info && info.published) row.published_at = row.checked_at;
    /* 'id' alone, and correctly so: 039 changed the keys on wh24_tickets and
       wh24_marks, not on wh24_sync, which is still the one-row table keyed on
       id. Checked rather than changed by reflex. */
    const { data, error } = await c.from(WH24S).upsert(row, { onConflict: 'id' }).select().maybeSingle();
    if (error) return null;                       /* never fail a sync over its own timestamp */
    return data || null;
  }

  /* ------------------------------------------- what each sync moved (094)

     THE RECORDED HISTORY, as against the one the feed works out. Until 094
     the Inbox re-derived every past sync from the tickets as they stand
     now, and a ticket carries one prev_state - one transition - so a later
     sync rewriting a ticket took that ticket out of the older run's group
     and the older run decayed to 'Nothing moved'. These two read what was
     written down at the time instead, which no later sync can touch.

     BOTH ARE OPTIONAL. A database without 094 returns ok:false and the page
     carries on deriving, exactly as it did - this must not be able to break
     a tool that was working. */
  const WH24A = 'wh24_activity', WH24R = 'wh24_runs';
  function wh24Missing(e){
    return !!e && /does not exist|schema cache|could not find the table|relation .* does not exist/i.test(e.message || '');
  }
  async function wh24Moves(sinceISO){
    const c = await client(); if (!c) return { ok: false, moves: [], since: null };
    let q = c.from(WH24A).select('at,ticket,stream,site,site_name,kind,from_state,to_state')
             .order('at', { ascending: false }).order('id', { ascending: false }).limit(4000);
    if (sinceISO) q = q.gte('at', sinceISO);
    const { data, error } = await q;
    if (error) return { ok: !wh24Missing(error), moves: [], since: null, error: error.message };
    const rows = data || [];
    /* THE OLDEST THING IN THE LOG IS WHERE THE RECORD BEGINS, and the page
       needs it to say where its derived guesses stop being guesses. Asked
       for separately, because the list above is windowed and capped and its
       last row is the oldest IN THE WINDOW, not the oldest there is. */
    const first = await c.from(WH24A).select('at').order('at', { ascending: true }).limit(1);
    return { ok: true, moves: rows,
             since: (!first.error && first.data && first.data[0]) ? first.data[0].at : null };
  }
  /* What a run COMPARED - including the rows it found unchanged, which are
     never written and so cannot be counted from the log. */
  async function wh24Runs(sinceISO){
    const c = await client(); if (!c) return { ok: false, runs: [] };
    let q = c.from(WH24R).select('at,tickets,moved,quiet,by').order('at', { ascending: false }).limit(400);
    if (sinceISO) q = q.gte('at', sinceISO);
    const { data, error } = await q;
    if (error) return { ok: !wh24Missing(error), runs: [], error: error.message };
    return { ok: true, runs: data || [] };
  }
  /* Written after a publish, with the stamp the publish itself used so the
     run and its movements line up. Never throws: a sync is not failed over
     its own bookkeeping, the same rule wh24NoteCheck follows. */
  async function wh24NoteRun(at, info){
    if (!at) return null;
    const c = await client(); if (!c) return null;
    const s = await session(); if (!s) return null;
    const n = k => (info && info[k] != null ? Number(info[k]) : 0);
    const row = { at: at, tickets: n('tickets'), moved: n('moved'), quiet: n('quiet'),
                  by: (info && info.by) || null };
    const { data, error } = await c.from(WH24R).upsert(row, { onConflict: 'at' }).select().maybeSingle();
    if (error) return null;
    return data || null;
  }

  /* ------------------------------------------------- the ticket's own PDFs

     The documents WorkHub already holds, kept where the team can open them
     without a WorkHub login. Nothing is generated: every byte is the file the
     sync downloaded from the card it is attached to.

     KEYED ON (ticket, stream). A PH2 card carries two documents - Advantis
     issues on a Goods Issue Note, ACE on an Activity Report - so a path built
     from the ticket alone would have the second overwrite the first and the
     tool would offer the Advantis note while you were reading the ACE row.
     '_' stands in for the empty stream PH1 and Bulk use, because a path
     segment cannot be empty.

     The name is built so a human can tell what a file is without opening it:
     the site, the stream, and the GI or report number.

     upsert:true, deliberately. A re-sync of the same document should replace
     it rather than fail - the bytes are identical and the alternative is a
     sync that dies on its second run. */
  const WH24B = 'wh24-docs';
  function wh24DocPath(t, g){
    const seg = v => String(v == null ? '' : v).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    const stream = seg(t.stream) || '_';
    const num = seg(g.gi || g.rep) || 'no-number';
    const name = [seg(t.site) || 'no-site', stream, num].join('__') + '.pdf';
    return String(t.id) + '/' + stream + '/' + name;
  }
  async function wh24PutDoc(t, g, blob){
    /* ---- NOTHING UNVERIFIED REACHES THE BUCKET ----

       The page checks these bytes too, twice. This check is here as well, and
       deliberately does not share that code, because this function is the only
       thing in the system that can write to that bucket and the bucket has no
       backup. Both checks have to be removed to get a broken file in.

       It earned its place: a detached ArrayBuffer became an empty Blob, the
       upload returned no error, the signed URL resolved, the row got a path
       and a Download button, and the first thing that noticed was Chrome
       refusing to open the file. Every layer called it a success. */
    const size = blob ? blob.size : 0;
    if (size < 1024)
      throw new Error(size + ' bytes is not a PDF – refused, nothing was stored');
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (!(head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46))
      throw new Error('does not begin %PDF – refused, nothing was stored');

    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const path = wh24DocPath(t, g);
    const { error } = await c.storage.from(WH24B).upload(path, blob, {
      contentType: 'application/pdf', upsert: true });
    /* A bucket that is not there yet is not a reason to fail a sync. 041 may
       not have been run, and the tickets matter more than the attachments. */
    if (error) {
      if (/bucket not found|does not exist/i.test(error.message)) return null;
      throw new Error(error.message);
    }
    return path;
  }
  /* The bucket is private, so a path is not a URL. Short-lived links, asked
     for at the moment somebody clicks. */
  /* THE FILENAME IS PART OF THE LINK, not of the anchor that opens it.
     <a download="1718878 2026-04-29.pdf"> was ignored outright: the download
     attribute only works same-origin, and the signed URL is on supabase.co
     while the page is on emortia.com, so Chrome dropped the name and saved the
     object under its storage path instead. Every layer looked right - the
     attribute was on the button, the test asserted it was there - and the only
     program whose opinion counts disagreed.
     Supabase returns Content-Disposition: attachment from this option, and
     that header comes from the same origin as the bytes, so it is honoured.
     Note the consequence: attachment means the file SAVES rather than opening
     in a tab. */
  async function wh24DocLink(path, seconds, name){
    const c = await client(); if (!c || !path) return null;
    const { data, error } = await c.storage.from(WH24B)
      .createSignedUrl(path, seconds || 300, name ? { download: String(name) } : undefined);
    return error ? null : (data ? data.signedUrl : null);
  }

  /* ---- THE PAYLOAD, AND A WAY TO CLOSE THE CHANNEL ----

     This used to hand the caller nothing but a table name, so the only
     possible response was "something changed, read everything again". WH24
     did exactly that: one full table read per changed row. A sync of 689
     rows, with a second tab open, was 689 full reads - and at 1.28 MB each
     that is the 1 GB day on the chart.

     postgres_changes already carries the row. Passing the payload through
     lets a caller patch one row in memory for no egress at all beyond the
     realtime message, which is already paid for.

     ONE SHAPE IN THE ARRAY, whatever that shape is. The page holds what
     wh24Load selects and the payload carries the whole row; storing the two
     differently would leave anything reading t.gins behaving differently
     depending on whether that row happened to have changed recently - a bug
     that appears only under load and only for some rows. So this projection
     and wh24Load's column list change TOGETHER, always.

     26 October: wh24Load reads '*', so the matching projection is the whole
     row. While the page read was narrow this stripped the heavy columns -
     which meant a realtime update also took `gins` off any row it touched,
     so a Download button would have vanished mid-session even once the page
     read was fixed. Narrowing a payload saves nothing anyway: those bytes
     have already arrived and been paid for.

     Returns a teardown. A channel that is never closed is the other half of
     the bill. */
  function wh24Narrow(row){
    return row;
  }

  async function wh24Subscribe(fn){
    const c = await client(); if (!c) return null;
    const hand = (what) => (p) => {
      /* No `new` means the payload could not carry the row - Realtime drops
         anything over its size cap. That is a REFETCH, never a skip: a row
         quietly left at its old value is the failure this whole change is
         about. */
      const row = p && p.new && Object.keys(p.new).length ? wh24Narrow(p.new) : null;
      fn(what, { type: p && p.eventType, row, id: p && p.old && p.old.id,
                 whole: p && p.new ? p.new : null, usable: !!row });
    };
    const ch = c.channel('wh24_live')
      .on('postgres_changes', { event: '*', schema: 'public', table: WH24T }, hand('tickets'))
      .on('postgres_changes', { event: '*', schema: 'public', table: WH24M }, hand('marks'))
      .on('postgres_changes', { event: '*', schema: 'public', table: WH24S }, hand('sync'))
      /* The channel's own status. A resubscribe after an error or a timeout
         means events were missed while it was down, and nothing replays
         them - so the caller is told, and reconciles. */
      .subscribe((status) => fn('status', { status }));
    return () => { try { c.removeChannel(ch); } catch (e) {} };
  }

  /* ---------------------------------------------------- lyric video projects

     Timing a song word by word is an hour that used to live in one browser.
     These keep it on the server instead, saved as a draft while the work is
     still going, so an unfinished song survives a cleared cache or a move to
     another machine. */
  const LYRIC = 'lyric_projects', LBUCKET = 'lyric';
  /* past this the browser is holding the whole file in memory to send it, and
     a WAV is not worth that - the name is remembered instead */
  const LYRIC_MAX = 60 * 1024 * 1024;

  async function lyricList(limit){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(LYRIC).select('*')
      .order('updated_at', { ascending: false }).limit(limit || 100);
    if (error) return { rows: [], error: error.message };
    return { rows: data || [], error: null };
  }

  async function lyricGet(id){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.from(LYRIC).select('*').eq('id', id).single();
    return error ? null : data;
  }

  /* Files are filed under the owner's uid because the storage policies read
     that first path segment - it is what stops one account reaching another's
     artwork by guessing. */
  async function lyricUpload(kind, blob, name){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    if (blob.size > LYRIC_MAX) return null;      // caller falls back to the name
    const ext = (String(name || '').match(/\.([a-z0-9]{1,5})$/i) || [, 'bin'])[1].toLowerCase();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const path = s.user.id + '/' + stamp + '-' + kind + '.' + ext;
    const { error } = await c.storage.from(LBUCKET).upload(path, blob, {
      contentType: blob.type || 'application/octet-stream', upsert: false });
    if (error) throw new Error(error.message);
    return path;
  }

  async function lyricLink(path, seconds){
    const c = await client(); if (!c || !path) return null;
    const { data, error } = await c.storage.from(LBUCKET)
      .createSignedUrl(path, seconds || 7200);
    return error ? null : (data ? data.signedUrl : null);
  }

  /* Saving the same project again updates it rather than piling up copies -
     which is what lets this be called on a timer while the work goes on. */
  async function lyricSave(p){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const row = {
      name: p.name || 'Untitled',
      status: p.status === 'done' ? 'done' : 'draft',
      lyrics: p.lyrics || '',
      settings: p.settings || {},
      art_path: p.artPath || null,
      audio_path: p.audioPath || null,
      track_pick: p.trackPick == null ? null : String(p.trackPick),
      audio_name: p.audioName || null,
      created_by: s.user.id
    };
    const q = p.id
      ? c.from(LYRIC).update(row).eq('id', p.id).select().single()
      : c.from(LYRIC).insert(row).select().single();
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  }

  /* The files go with the row, for the same reason as the ESN images: a row
     deleted with its art left behind is storage nobody can find again. */
  async function lyricDelete(id, paths){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const keep = (paths || []).filter(Boolean);
    if (keep.length) await c.storage.from(LBUCKET).remove(keep);
    const { error } = await c.from(LYRIC).delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  /* ------------------------------------------------------- design sheets

     A design book used to live in whichever browser it was dropped into.
     These put it on the server, and - the part that matters - write only the
     sites that actually differ from what is already there. A vendor resending
     the same book with one azimuth moved should touch one row, not 245. */
  const DSITES = 'design_sites', DBATCH = 'design_batches';

  /* What the server already holds for a scope: {SITEID: fingerprint}. Asked
     for on its own so the diff can be worked out before anything is written,
     and so the whole payload does not have to come down to do it. */
  async function designFingerprints(scope){
    const c = await client(); if (!c) return {};
    const out = {};
    const PAGE = 1000;
    for (let from = 0;; from += PAGE){
      const { data, error } = await c.from(DSITES)
        .select('site_id,fingerprint').eq('scope', scope).range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      (data || []).forEach(r => { out[r.site_id] = r.fingerprint; });
      if (!data || data.length < PAGE) break;
    }
    return out;
  }

  async function designLoad(scope){
    const c = await client(); if (!c) return { sites: [], error: 'offline' };
    const out = [];
    const PAGE = 500;
    for (let from = 0;; from += PAGE){
      const { data, error } = await c.from(DSITES)
        .select('site_id,data,fingerprint,project,batch,first_seen,updated_at')
        .eq('scope', scope).order('site_id').range(from, from + PAGE - 1);
      if (error) return { sites: [], error: error.message };
      (data || []).forEach(r => out.push(Object.assign({}, r.data, {
        siteId: r.site_id, _fingerprint: r.fingerprint, _project: r.project,
        _batch: r.batch, _firstSeen: r.first_seen, _updatedAt: r.updated_at })));
      if (!data || data.length < PAGE) break;
    }
    return { sites: out, error: null };
  }

  /* Writes the plan a caller worked out with DesignSync. Only plan.write is
     sent; everything the book listed and did not change is left untouched,
     and everything the book never mentioned is left alone entirely - a batch
     file covers its own batch and must not wipe the ones around it. */
  async function designPublish(scope, plan, meta, onProgress){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session();
    if (!s) throw new Error('Sign in first - the write policies check auth.uid().');

    const rows = (plan.write || []).map(w => ({
      scope, site_id: w.siteId, data: w.site, fingerprint: w.fingerprint,
      project: w.project || null,
      batch: (meta && meta.file) || null,
      updated_at: new Date().toISOString(), updated_by: s.user.id
    }));

    const CHUNK = 250;
    for (let i = 0; i < rows.length; i += CHUNK){
      const { error } = await c.from(DSITES)
        .upsert(rows.slice(i, i + CHUNK), { onConflict: 'scope,site_id' });
      if (error) throw new Error(error.message);
      if (onProgress) onProgress(Math.min(i + CHUNK, rows.length), rows.length);
    }

    /* the line in the log, written even when nothing moved - "we looked and
       nothing had changed" is worth being able to see later */
    const cnt = plan.counts || {};
    const { error: bErr } = await c.from(DBATCH).insert({
      scope, file_name: (meta && meta.file) || null,
      sites: cnt.total || 0, added: cnt.added || 0,
      changed: cnt.changed || 0, unchanged: cnt.unchanged || 0,
      changed_ids: (plan.changed || []).map(x => x.siteId).slice(0, 500),
      uploaded_by: s.user.id, uploaded_name: (meta && meta.who) || null
    });
    if (bErr) throw new Error(bErr.message);
    return rows.length;
  }

  async function designBatches(limit){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from(DBATCH).select('*')
      .order('uploaded_at', { ascending: false }).limit(limit || 40);
    if (error) return { rows: [], error: error.message };
    return { rows: data || [], error: null };
  }

  async function designSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('design_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: DSITES }, hit)
        .subscribe(status),
      fn);
  }

  /* ------------------------------------------------------- feature locks

     One row per feature, holding the tier it is at: 'public', 'tooway' or
     'mine'. Mine is the default everywhere - a feature with no row is the
     owner's, and a read that fails leaves everything shut rather than open.

     The table is readable without a session, which it has to be: a page can
     only know that something is public by asking, and asking is the one thing
     somebody with no session cannot do if the answer needs a session. What it
     gives away is the list of switches and where they are set, which is what
     the Owner page puts on screen anyway. */
  /* The same four words as access.js, the Owner page and feature_tier() in
     the database. This list was left at three when the admin tier was added,
     and because an unknown tier fell through to 'mine' below, pressing Admin
     did not fail - it quietly wrote the most restrictive tier instead. A list
     that has to agree with three other places is worth checking against them
     when any of the four changes. */
  const TIERS = ['public', 'tooway', 'admin', 'mine'];
  const asTier = (t, unlocked) =>
    TIERS.indexOf(String(t)) > -1 ? String(t) : (unlocked ? 'tooway' : 'mine');

  /* Migration 089: who can open a feature is a set of ticks - any of these three. The owner is
     never in it because the owner is never shut out; an empty set is "only me". The tier is kept
     as a shadow the database rewrites from the set, for anything still reading it. */
  const AUDIENCES = ['public', 'tooway', 'admin'];
  const audFromTier = t => t === 'public' ? ['public'] : t === 'tooway' ? ['tooway']
    : t === 'admin' ? ['admin'] : [];
  const tierFromAud = a => a.indexOf('public') > -1 ? 'public' : a.indexOf('tooway') > -1 ? 'tooway'
    : a.indexOf('admin') > -1 ? 'admin' : 'mine';

  async function featureLocks(){
    const c = await client(); if (!c) return {};
    let { data, error } = await c.from('feature_locks').select('feature,tier,audiences,unlocked,note,updated_at');
    /* Before 089 there is no audiences column, and the whole select fails rather than the one
       column - so ask again without it and read each set off the tier. */
    if (error && /audiences/i.test(error.message || '')) {
      ({ data, error } = await c.from('feature_locks').select('feature,tier,unlocked,note,updated_at'));
    }
    /* Migration 015 adds the column. Until it is run the select above fails on
       the whole query rather than the one column, so fall back to the boolean
       and translate - otherwise every switch reads as shut for as long as the
       migration is outstanding. */
    if (error && /tier/i.test(error.message || '')) {
      ({ data, error } = await c.from('feature_locks').select('feature,unlocked,note,updated_at'));
    }
    if (error) return {};
    const out = {};
    (data || []).forEach(r => {
      const tier = asTier(r.tier, r.unlocked);
      const aud = Array.isArray(r.audiences)
        ? r.audiences.filter(a => AUDIENCES.indexOf(a) > -1) : audFromTier(tier);
      out[r.feature] = { tier, aud, unlocked: !!r.unlocked,
                         note: r.note || '', at: r.updated_at };
    });
    return out;
  }

  /* `unlocked` is a generated column after 015 - a shadow of the tier, not a
     second answer - so only the tier is ever written. */
  async function setFeatureLock(feature, tier, note){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    /* Refused rather than coerced. Falling back to the safest value sounds
        careful and is how the missing tier above went unnoticed: the switch
        appeared to do nothing while writing something else. */
    if (TIERS.indexOf(String(tier)) < 0) throw new Error('"' + tier + '" is not one of the tiers.');
    const t = String(tier);
    const { error } = await c.from('feature_locks').upsert(
      { feature, tier: t, note: note || null,
        updated_at: new Date().toISOString(), updated_by: s.user.id },
      { onConflict: 'feature' });
    /* the policy is the real lock; if it refuses, say so plainly */
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only the owner can change these.'
      : /feature_locks_tier_shape|violates check/i.test(error.message || '')
        ? 'The database will not accept that tier yet – run migration 022 in Supabase.'
      : /tier/i.test(error.message || '')
        ? 'The tiers are not set up yet – run migration 015 in Supabase.'
        : error.message);
  }

  /* The Owner page's ticks. The whole set is written at once, so a tick and the row it lands in
     cannot disagree; the trigger in 089 writes the matching tier beside it. */
  async function setFeatureAudiences(feature, audiences){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const list = Array.isArray(audiences) ? audiences.map(String) : [];
    const bad = list.filter(a => AUDIENCES.indexOf(a) < 0);
    if (bad.length) throw new Error('"' + bad[0] + '" is not one of the audiences.');
    const aud = AUDIENCES.filter(a => list.indexOf(a) > -1);
    const { error } = await c.from('feature_locks').upsert(
      { feature, audiences: aud, tier: tierFromAud(aud),
        updated_at: new Date().toISOString(), updated_by: s.user.id },
      { onConflict: 'feature' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only the owner can change these.'
      : /audiences/i.test(error.message || '')
        ? 'The ticks are not set up yet – run migration 089 in Supabase.'
        : error.message);
  }

  /* ---------------------------------------------------------------- seasons

     The days the front page dresses for (migration 090). Readable signed out - the front page
     has to know before anyone signs in. null, not [], when the table is not there yet, so the
     page can tell "nothing stored" from "nothing to read" and keep its built-in list. */
  const SEASON_COLS = 'key,name,starts,ends,theme,color,kind,year,shown,about,sort,parts,words,updated_at';
  async function seasons(){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.from('seasons').select(SEASON_COLS).order('sort');
    if (error) return null;
    return data || [];
  }
  async function seasonSave(row){
    const c = await client(); if (!c) throw new Error('Not connected.');
    const s = await session(); if (!s) throw new Error('Sign in first.');
    const md = v => /^[01][0-9]-[0-3][0-9]$/.test(String(v || ''));
    if (!row || !row.key) throw new Error('Which day?');
    if (!md(row.starts) || !md(row.ends)) throw new Error('Dates are month and day, like 12-25.');
    const out = { key: row.key, name: row.name, starts: row.starts, ends: row.ends,
      theme: row.theme, color: row.color, kind: row.kind,
      year: row.year == null ? null : Number(row.year), shown: !!row.shown,
      about: row.about || null, sort: Number(row.sort) || 0,
      parts: (row.parts && typeof row.parts === 'object' && !Array.isArray(row.parts)) ? row.parts : {},
      words: Array.isArray(row.words) ? row.words.map(String).filter(w => w.trim()).slice(0, 12) : [] };
    const { error } = await c.from('seasons').upsert(out, { onConflict: 'key' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only the owner can change these.'
      : /seasons/i.test(error.message || '') && /exist|schema cache/i.test(error.message || '')
        ? 'The seasons are not set up yet – run migration 090 in Supabase.'
        : error.message);
  }

  async function onFeatureLocks(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('locks_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'feature_locks' }, hit)
        .subscribe(status),
      fn);
  }

  /* ---------------------------------------------------- the team directory

     Ninety-seven people with their mobiles and NIC numbers. It lives here and
     nowhere else - see the note at the top of supabase/012_team.sql for why
     it is not a file in the repository like the site lookups are.

     Reading needs an account. Writing is the owner's, enforced by the policy
     rather than by which buttons the page draws. */
  const TGROUPS = 'team_groups', TPEOPLE = 'team_people', TVEHICLES = 'team_vehicles';

  /* One shape out: teams in their order, each carrying its own people and
     vehicles. Three queries rather than a join, because supabase's embedded
     selects need a foreign-key hint and three round trips in parallel cost
     less than getting that wrong. */
  /* The directory's change log (migration 079): newest first, the last 200. Filled by triggers,
     never written from the page. A table that is not there yet reads as no changes, with the reason. */
  async function teamActivity(){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };
    const { data, error } = await c.from('team_activity').select('*').order('at', { ascending: false }).limit(200);
    if (error) return { rows: [], error: /does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'The change log is not switched on yet - migration 079.' : error.message };
    return { rows: (data || []).map(r => ({ at: r.at, action: r.action, kind: r.kind, name: r.name || '',
      team: r.team || '', detail: r.detail || '', by: r.actor_name || '' })), error: null };
  }
  async function teamLoad(){
    const c = await client(); if (!c) return { teams: [], error: 'offline' };
    const [g, p, v] = await Promise.all([
      c.from(TGROUPS).select('*').order('sort', { ascending: true }),
      c.from(TPEOPLE).select('*').order('sort', { ascending: true }),
      c.from(TVEHICLES).select('*').order('sort', { ascending: true })
    ]);
    /* Nothing on screen should name a table or a schema cache. Before the
       migration is run this said "Could not find the table 'public.team_groups'
       in the schema cache", which tells whoever is reading it nothing they can
       act on - and tells everybody else the shape of the database. */
    const bad = g.error || p.error || v.error;
    if (bad) return { teams: [], error:
      /does not exist|schema cache|could not find the table/i.test(bad.message)
        ? 'The directory is not switched on yet. Sithara has one step left to do.'
      : /jwt|not authenticated|row-level security|permission/i.test(bad.message)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
      : /fetch|network|failed to|timeout/i.test(bad.message)
        ? 'No connection just now. Try again in a moment.'
      : bad.message };

    const teams = (g.data || []).map(r => ({
      id: r.id, team: r.team, source: r.source || 'other', sort: r.sort || 0,
      people: [], vehicles: []
    }));
    const by = {};
    teams.forEach(t => { by[t.id] = t; });
    /* a row whose team has gone is dropped rather than thrown - the cascade
       should have taken it, and a directory that will not load because of one
       orphan is worse than a directory missing one line */
    (p.data || []).forEach(r => { if (by[r.team_id]) by[r.team_id].people.push({
      id: r.id, name: r.name || '', mobile: r.mobile || '', nic: r.nic || '',
      company: r.company || '', role: r.role || '',
      /* absent until migration 028 is run, and read as "not verified" then */
      verifiedAt: r.verified_at || null, verifiedName: r.verified_name || '' }); });
    (v.data || []).forEach(r => { if (by[r.team_id]) by[r.team_id].vehicles.push({
      id: r.id, reg: r.reg || '', kind: r.kind || '', driver: r.driver || '' }); });
    return { teams, error: null };
  }

  /* Nothing on screen should name a table or a policy. "Only the owner can
     change these" is the whole of what somebody needs to know. */
  function teamErr(e){
    const m = String((e && e.message) || e || '');
    if (/row-level security|permission|policy/i.test(m)) throw new Error('Only Sithara can change the directory.');
    if (/duplicate|unique/i.test(m)) throw new Error('There is already a team with that name.');
    if (/jwt|not authenticated/i.test(m)) throw new Error('Your sign-in has run out. Reload and sign in again.');
    throw new Error(m || 'That did not save.');
  }
  async function tc(){ const c = await client(); if (!c) throw new Error('Not connected just now.'); return c; }

  /* sort is "one past the last", so a new row lands at the bottom of the list
     it was added to rather than in the middle of somebody else's ordering */
  const nextSort = list => (list || []).length;

  async function teamAddGroup(id, name, sort){
    const c = await tc();
    const { error } = await c.from(TGROUPS).insert(
      { id, team: name, source: 'custom', sort: sort || 0 });
    if (error) teamErr(error);
  }
  async function teamRenameGroup(id, name){
    const c = await tc();
    const { error } = await c.from(TGROUPS).update({ team: name }).eq('id', id);
    if (error) teamErr(error);
  }
  /* the people and the vehicles go with it - that is the cascade in 012, not
     three deletes from here that could half-finish */
  async function teamDeleteGroup(id){
    const c = await tc();
    const { error } = await c.from(TGROUPS).delete().eq('id', id);
    if (error) teamErr(error);
  }

  async function teamSavePerson(p){
    const c = await tc();
    const row = { team_id: p.teamId, name: p.name, mobile: p.mobile || null,
                  nic: p.nic || null, company: p.company || null, role: p.role || null };
    const { error } = p.id
      ? await c.from(TPEOPLE).update(row).eq('id', p.id)
      : await c.from(TPEOPLE).insert(Object.assign({ sort: p.sort || 0 }, row));
    if (error) teamErr(error);
  }
  async function teamDeletePerson(id){
    const c = await tc();
    const { error } = await c.from(TPEOPLE).delete().eq('id', id);
    if (error) teamErr(error);
  }

  /* The verified mark goes through team_verify() in migration 028, which asks
     the role on the server and records who and when. Editing the record takes
     the mark off again there, not here. */
  async function teamVerify(id, on){
    const c = await tc();
    const { error } = await c.rpc('team_verify', { p_id: id, p_on: !!on });
    if (!error) return;
    const m = String(error.message || '');
    if (/does not exist|schema cache|could not find/i.test(m))
      throw new Error('team_verify() is not in the database – run migration 028.');
    if (/only the owner or an office admin/i.test(m))
      throw new Error('Only the owner or an office admin can verify a record.');
    if (/not in the directory/i.test(m))
      throw new Error('That person is not in the directory any more.');
    teamErr(error);
  }

  async function teamSaveVehicle(v){
    const c = await tc();
    const row = { team_id: v.teamId, reg: v.reg, kind: v.kind || null, driver: v.driver || null };
    const { error } = v.id
      ? await c.from(TVEHICLES).update(row).eq('id', v.id)
      : await c.from(TVEHICLES).insert(Object.assign({ sort: v.sort || 0 }, row));
    if (error) teamErr(error);
  }
  async function teamDeleteVehicle(id){
    const c = await tc();
    const { error } = await c.from(TVEHICLES).delete().eq('id', id);
    if (error) teamErr(error);
  }

  /* An upload writes only what the plan says moved. Inserts go in one call
     each for people and vehicles; updates go one at a time because each
     targets its own row. Nothing here deletes - the plan never asks it to. */
  async function teamApplyImport(plan){
    const c = await tc();
    const done = { teams:0, add:0, update:0, addV:0, updateV:0 };

    if ((plan.newTeams || []).length){
      const { error } = await c.from(TGROUPS).insert(plan.newTeams.map((t, i) => ({
        id: t.id, team: t.team, source: 'sheet', sort: 1000 + i })));
      if (error) teamErr(error);
      done.teams = plan.newTeams.length;
    }
    if ((plan.add || []).length){
      const { error } = await c.from(TPEOPLE).insert(plan.add.map(p => ({
        team_id: p.teamId, name: p.name, mobile: p.mobile || null, nic: p.nic || null,
        company: p.company || null, role: p.role || null, sort: p.sort || 0 })));
      if (error) teamErr(error);
      done.add = plan.add.length;
    }
    for (const p of (plan.update || [])){
      const { error } = await c.from(TPEOPLE).update({
        name: p.name, mobile: p.mobile || null, nic: p.nic || null,
        company: p.company || null, role: p.role || null }).eq('id', p.id);
      if (error) teamErr(error);
      done.update++;
    }
    if ((plan.addV || []).length){
      const { error } = await c.from(TVEHICLES).insert(plan.addV.map(v => ({
        team_id: v.teamId, reg: v.reg, kind: v.kind || null,
        driver: v.driver || null, sort: v.sort || 0 })));
      if (error) teamErr(error);
      done.addV = plan.addV.length;
    }
    for (const v of (plan.updateV || [])){
      const { error } = await c.from(TVEHICLES).update({
        reg: v.reg, kind: v.kind || null, driver: v.driver || null }).eq('id', v.id);
      if (error) teamErr(error);
      done.updateV++;
    }
    return done;
  }

  /* ---------------------------------------------------- the delete gate

     A salt and a PBKDF2 hash of the password that has to be typed before
     anything is removed. See the note at the top of
     supabase/014_team_delete_gate.sql: this guards the owner against their
     own hand, not the directory against other people. */
  async function gateGet(id){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.from('owner_gate').select('salt,hash,iter')
      .eq('id', id || 'team-delete').maybeSingle();
    if (error) return null;                      // no table yet reads as "not set"
    return data || null;
  }
  async function gateSet(id, rec){
    const c = await tc();
    const { error } = await c.from('owner_gate').upsert(
      { id: id || 'team-delete', salt: rec.salt, hash: rec.hash, iter: rec.iter },
      { onConflict: 'id' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara can set that.'
      : /does not exist|schema cache/i.test(error.message)
      ? 'The delete gate is not switched on yet - migration 014 has not been run.'
      : error.message);
  }

  async function teamSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => {
        const ch = c.channel('team_live');
        [TGROUPS, TPEOPLE, TVEHICLES].forEach(t =>
          ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, hit));
        ch.subscribe(status);
        return ch;
      },
      fn);
  }

  /* --------------------------------------------------------------- insight

     A row per page view, and a row per sign-in. No IP addresses: every request
     reaches Supabase through its pooler, so the address on it is the pooler's
     and not the visitor's - and none of the questions being asked need one.
     What identifies a browser is two random strings this file makes and keeps,
     one per browser and one per sitting, which mean nothing anywhere else and
     cannot be worked back into a person.

     Failures here are swallowed on purpose. Counting visits is not worth one
     visitor seeing an error, and a site that breaks when its analytics are off
     is a worse site than one that quietly stops counting. */
  const VKEY = 'emortia_visitor', SKEY = 'emortia_sess';
  function randId(){
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    return Array.from(b).map(x => x.toString(16).padStart(2,'0')).join('');
  }
  function visitorId(){
    try { let v = localStorage.getItem(VKEY); if (!v){ v = randId(); localStorage.setItem(VKEY, v); } return v; }
    catch(e){ return randId(); }        // private window: counted, never remembered
  }
  function sessId(){
    try { let v = sessionStorage.getItem(SKEY); if (!v){ v = randId(); sessionStorage.setItem(SKEY, v); } return v; }
    catch(e){ return randId(); }
  }
  /* Coarse on purpose. "phone / Chrome" is enough to know what to design for;
     the full user-agent string is a fingerprint and is not kept. */
  function machine(){
    const ua = navigator.userAgent || '';
    const device = /iPad|Tablet/i.test(ua) ? 'tablet'
                 : /Mobi|Android|iPhone/i.test(ua) ? 'phone' : 'desktop';
    /* Plain string tests rather than regexes: the tokens are literal, the
       order matters (Edge and Opera both claim Chrome, Chrome claims Safari),
       and there is no escaping to get wrong. */
    const has = t => ua.indexOf(t) > -1;
    const platform = has('Windows')  ? 'Windows'
                   : has('Android')  ? 'Android'
                   : (has('iPhone') || has('iPad')) ? 'iOS'
                   : has('Mac OS')   ? 'macOS'
                   : has('Linux')    ? 'Linux' : '';
    const browser = has('Edg/')     ? 'Edge'
                  : has('OPR/')     ? 'Opera'
                  : has('Firefox/') ? 'Firefox'
                  : has('Chrome/')  ? 'Chrome'
                  : has('Safari/')  ? 'Safari' : 'Other';
    return { device, browser, platform };
  }
  async function trackVisit(path){
    try {
      /* The database refuses the owner's rows anyway - that check is the first
         line of track_visit and is the one that counts, because it is the one
         a browser cannot edit out. This is only so the owner's own machine
         does not make the round trip at all. */
      if (window.Access && window.Access.isOwner && window.Access.isOwner()) return;
      const c = await client(); if (!c) return;
      const m = machine();
      /* the referrer's host, never the whole address - the path somebody came
         from is their business and is not needed to know they came */
      let ref = '';
      try { const r = document.referrer;
        if (r){ const h = new URL(r).host; if (h && h !== location.host) ref = h; } } catch(e){}
      await c.rpc('track_visit', {
        p_path: path || location.pathname, p_ref: ref,
        p_visitor: visitorId(), p_sess: sessId(),
        p_device: m.device, p_browser: m.browser,
        p_tz: (Intl.DateTimeFormat().resolvedOptions().timeZone || ''),
        p_lang: (navigator.language || ''), p_w: window.innerWidth || 0
      });
    } catch(e){}
  }
  async function trackSignIn(){
    try {
      if (window.Access && window.Access.isOwner && window.Access.isOwner()) return;
      const c = await client(); if (!c) return;
      const m = machine();
      await c.rpc('track_signin', { p_visitor: visitorId(), p_device: m.device,
        p_browser: m.browser, p_platform: m.platform });
    } catch(e){}
  }

  /* Reading it back. Owner only, and the functions check that themselves -
     they count rows the caller cannot select, so the check cannot be left to
     a policy. */
  async function insightSummary(days){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.rpc('insight_summary', { p_days: days || 30 });
    if (error) throw new Error(tidyInsight(error.message));
    return data;
  }
  async function insightDaily(days){
    const c = await client(); if (!c) return [];
    const { data, error } = await c.rpc('insight_daily', { p_days: days || 30 });
    if (error) throw new Error(tidyInsight(error.message));
    return data || [];
  }
  async function insightBy(field, days, limit){
    const c = await client(); if (!c) return [];
    const { data, error } = await c.rpc('insight_by',
      { p_field: field, p_days: days || 30, p_limit: limit || 12 });
    if (error) throw new Error(tidyInsight(error.message));
    return data || [];
  }
  async function insightDevices(days){
    const c = await client(); if (!c) return [];
    const { data, error } = await c.rpc('insight_devices', { p_days: days || 90 });
    if (error) throw new Error(tidyInsight(error.message));
    return data || [];
  }
  /* The owner leaves a note against a browser; that browser reads it the next
     time it loads a page and signs itself out. Supabase will not let one
     browser end another's session - that needs the service-role key, which
     cannot live in a page anyone can view the source of. */
  async function revokeDevice(visitor, note){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.rpc('revoke_device', { p_visitor: visitor, p_note: note || '' });
    if (error) throw new Error(tidyInsight(error.message));
  }
  async function unrevokeDevice(visitor){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.rpc('unrevoke_device', { p_visitor: visitor });
    if (error) throw new Error(tidyInsight(error.message));
  }
  /* Asked once on the way in. Returns when this browser was signed out, or
     null. Failure is silence: a page that cannot reach the database has
     nothing to act on either way. */
  async function revokedAt(){
    try {
      const c = await client(); if (!c) return null;
      const { data, error } = await c.rpc('revoked_at', { p_visitor: visitorId() });
      if (error) return null;
      return data || null;
    } catch(e){ return null; }
  }
  function myVisitor(){ return visitorId(); }

  /* Which migration puts each of these in the database. A missing function
     used to be reported as "run migration 024" whatever was missing, which was
     wrong twice over once there were four of them: 024 could be applied and
     the message still appear, and it named a file that would not have helped.

     track_signin is the one worth explaining. It exists from 024, but with
     three arguments; 026 replaces it with a four-argument version that also
     takes the platform, and PostgREST resolves a call by name AND argument
     names - so calling the four-argument form against the three-argument
     function is reported as the function not existing at all. */
  const MADE_BY = {
    track_visit: '024', insight_summary: '024', insight_daily: '024', insight_by: '024',
    insight_devices: '024',
    track_signin: '026', revoked_at: '026', revoke_device: '026', unrevoke_device: '026',
    my_visitors: '027'
  };
  function tidyInsight(m){
    const msg = String(m || '');
    if (/does not exist|schema cache|could not find/i.test(msg)){
      /* the name out of "public.revoked_at(p_visitor)" or "function
         public.track_signin(...) does not exist" */
      const hit = msg.match(/public.([a-z_]+)/i) || msg.match(/functions+([a-z_]+)/i);
      const fn = hit && hit[1];
      const mig = fn && MADE_BY[fn];
      if (fn && mig) return fn + '() is not in the database – run migration ' + mig + '.';
      if (fn) return fn + '() is not in the database.';
      return 'Something Insight needs is not in the database yet.';
    }
    return /not yours to read/i.test(msg) ? 'Only Sithara can read this.' : msg;
  }

  /* ------------------------------------------------------ daily attendance

     A roster, one row per photograph, and the photographs in a private bucket.
     The face and the coordinates are the most personal thing this site holds,
     so nothing here is ever handed out unsigned - the grid asks for a link
     when it needs to show one, and those expire. */
  const ABUCKET = 'attend';

  async function attendPeople(){
    const c = await client(); if (!c) return { people: [], error: 'offline' };
    /* The directory's columns come from migration 081. Until it has been run the wider read
       fails on the missing column, and a roster that comes back empty is worse than one without
       photos - so it falls back to the columns every database already has. */
    let { data, error } = await c.from('attend_people')
      .select('id,name,role,sort,active,crew,phone,site,photo,dob,gender,leave_total').order('sort').order('name');
    if (error && /column|schema cache/i.test(error.message))
      ({ data, error } = await c.from('attend_people')
        .select('id,name,role,sort,active,crew,phone,site').order('sort').order('name'));
    if (error) return { people: [], error: tidyAttend(error.message) };
    return { people: (data || []).filter(p => p.active !== false), error: null };
  }
  async function attendAddPerson(p){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_people').upsert(
      { id: p.id, name: p.name, role: p.role || '', sort: p.sort || 0, active: true,
        crew: p.crew || '', phone: p.phone || '', site: p.site || '' },
      { onConflict: 'id' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara or an office admin can change the roster.' : error.message);
  }
  /* The days the country is not working. Read for whatever span is on screen,
     because a sheet that does not know about Poya reads it as an absence. */
  async function attendHolidays(from, to){
    const c = await client(); if (!c) return { days: [], error: 'offline' };
    let q = c.from('attend_holidays').select('day,name,kind');
    if (from) q = q.gte('day', from);
    if (to)   q = q.lte('day', to);
    const { data, error } = await q.order('day');
    if (error) return { days: [], error: tidyAttend(error.message) };
    return { days: data || [], error: null };
  }
  async function attendHolidaySave(day, name, kind){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!day || !String(name || '').trim()) throw new Error('A date and a name, at least.');
    const { error } = await c.from('attend_holidays').upsert(
      { day, name: String(name).trim().slice(0, 80), kind: kind || 'public' },
      { onConflict: 'day' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'You do not have permission to change the holidays.' : tidyAttend(error.message));
  }
  async function attendHolidayRemove(day){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_holidays').delete().eq('day', day);
    if (error) throw new Error(tidyAttend(error.message));
  }

  /* Editing somebody already on the roster. Separate from adding one, because
     an update that silently created a second person would be a quiet disaster
     in a table every attendance figure is counted against. */
  async function attendEditPerson(id, fields){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!id) throw new Error('There is nobody to change.');
    const patch = {};
    ['name','role','crew','phone','site'].forEach(k => {
      if (fields && fields[k] != null) patch[k] = String(fields[k]).trim();
    });
    /* The directory's own facts (migration 081). An empty box clears the fact rather than
       storing an empty string: a birthday of '' is not a date and the column would refuse it. */
    if (fields && fields.dob != null) patch.dob = String(fields.dob).trim() || null;
    if (fields && fields.gender != null){
      const g = String(fields.gender).trim().toLowerCase();
      patch.gender = g === 'male' || g === 'female' ? g : null;
    }
    if (fields && fields.leave_total != null){
      const n = String(fields.leave_total).trim();
      patch.leave_total = n === '' ? null : Math.max(0, Math.min(60, Number(n) || 0));
    }
    /* the photo is a small JPEG the page has already squared and shrunk (256 px); anything
       that is not one is refused here rather than stored */
    if (fields && fields.photo != null){
      const ph = String(fields.photo);
      if (ph && !/^data:image\/(jpeg|png|webp);base64,/.test(ph)) throw new Error('That photo could not be read.');
      if (ph.length > 200000) throw new Error('That photo is too large - try a smaller one.');
      patch.photo = ph || null;
    }
    if (patch.name === '') throw new Error('A name, at least.');
    if (!Object.keys(patch).length) return;
    const { error } = await c.from('attend_people').update(patch).eq('id', id);
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'You do not have permission to change the roster.'
      : /column .*(photo|dob|gender|leave_total)|schema cache/i.test(error.message)
        ? 'The photo, birthday, gender and leave need migration 081 - run it first.'
        : tidyAttend(error.message));
  }

  /* The places the work happens, by name. A record carries coordinates; a
     name for them is a separate fact, and looking it up is the only honest
     way to put one on a screen. */
  async function attendSites(){
    const c = await client(); if (!c) return { sites: [], error: 'offline' };
    const { data, error } = await c.from('attend_sites')
      .select('id,name,lat,lng,radius_m,active').order('name');
    if (error) return { sites: [], error: tidyAttend(error.message) };
    return { sites: (data || []).filter(x => x.active !== false), error: null };
  }
  async function attendSiteSave(x){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_sites').upsert(
      { id: x.id, name: x.name, lat: x.lat, lng: x.lng,
        radius_m: x.radius_m || 400, active: true }, { onConflict: 'id' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara can change the site list.' : error.message);
  }
  async function attendSiteRemove(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_sites').update({ active: false }).eq('id', id);
    if (error) throw new Error(error.message);
  }

  async function attendRemovePerson(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    /* Marked away rather than deleted: a name removed outright would take
       every past absence of that person with it. */
    const { error } = await c.from('attend_people').update({ active: false }).eq('id', id);
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara or an office admin can change the roster.' : error.message);
  }

  /* THE DAY WITHOUT THE PICTURES IN IT.

     This used to select photo_data with everything else, so opening a day
     dragged back every photograph whether or not anything drew them - and
     nothing did draw them, which is how they went unnoticed. They are ~35 kB
     of base64 each; a full roster of twenty clocking both ends is forty of
     them, about 1.4 MB, on every open of every day.

     So the day is read without them, and a second request asks only WHICH
     records have one. That second call selects nothing but the id, and the
     test is done in the database - neq('photo_data',''), not length() here -
     so no picture crosses the wire to answer it. The picture itself is
     fetched one at a time, by attendPhoto, when somebody opens it.

     Measured on the real template: the day view is 55.6 kB without them and
     1,450.9 kB with all forty inline, 26 times the weight. */
  async function attendDay(day){
    const c = await client(); if (!c) return { records: [], error: 'offline' };
    const { data, error } = await c.from('attend_records')
      .select('id,day,kind,taken_at,geo,members,ref')
      .eq('day', day).order('taken_at', { ascending: false });
    if (error) return { records: [], error: tidyAttend(error.message) };

    /* Which of them carry a photograph. Ids only - no payload. If this one
       fails the day still opens; the stamps simply do not offer a picture,
       which is the safe way to be wrong about it. */
    let withPhoto = {};
    const got = await c.from('attend_records').select('id')
      .eq('day', day).neq('photo_data', '').not('photo_data', 'is', null);
    if (!got.error) (got.data || []).forEach(r => { withPhoto[r.id] = 1; });

    return { records: (data || []).map(r => ({
      id: r.id, date: r.day, kind: r.kind, ts: new Date(r.taken_at).getTime(),
      geo: r.geo || '', members: r.members || [], ref: r.ref || '',
      /* Not the picture - whether there is one. The picture arrives later,
         and only for the stamp somebody actually opened. */
      hasPhoto: !!withPhoto[r.id]
    })), error: null };
  }

  /* One photograph, by the id of the stamp it belongs to. */
  async function attendPhoto(id){
    const c = await client(); if (!c) return { photo: '', error: 'offline' };
    const { data, error } = await c.from('attend_records')
      .select('photo_data').eq('id', id).maybeSingle();
    if (error) return { photo: '', error: tidyAttend(error.message) };
    /* A row that exists with an empty picture is not the same as a row that
       is not there, and the caller is told which. */
    if (!data) return { photo: '', error: 'That record is no longer there.' };
    return { photo: data.photo_data || '', error: null };
  }
  /* The office filing a photograph itself - rare, but the tool should not
     need the shared phone to correct a day. The picture goes in the row, the
     same as the one the plain screen sends, so there is one shape of record
     rather than two. */
  async function attendFile(rec, dataUrl){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_records').insert({
      id: rec.id, day: rec.date, kind: rec.kind,
      taken_at: new Date(rec.ts).toISOString(),
      geo: rec.geo || '', photo: '', photo_data: dataUrl || '',
      members: [], ref: rec.ref || ''
    });
    if (error) throw new Error(tidyAttend(error.message));
  }

  /* An entry the office typed rather than a photograph somebody sent.

     The crews do not always send one, and a sheet that can only record what
     arrived by camera records the days the camera was used rather than the
     days people worked. So: the same table, the same shape, one row per
     person per stamp - what differs is that photo_data is empty and the
     reference says who entered it instead of which device filed it.

     Deliberately one row per person rather than one row naming several. A
     photograph is a single fact about several people; a typed entry is a
     separate claim about each, made at a different moment, and it should be
     correctable one person at a time. */
  /* Changing the time on a stamp that is already there. The record keeps its
     id, so whatever is attached to it - the names ticked on a photograph,
     which other people share it - stays attached. Only the clock moves.

     A photographed stamp can be corrected too. The camera's clock is not
     always right, and a time that is wrong by an hour is worse than one the
     office typed: it looks like evidence. The row goes on saying which it
     was, because ref is untouched. */
  async function attendRetime(recId, day, hhmm, by){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const t = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!t) throw new Error('A time like 09:05.');
    const h = +t[1], m = +t[2];
    if (h > 23 || m > 59) throw new Error('A time like 09:05.');
    const when = new Date(day + 'T00:00:00');
    when.setHours(h, m, 0, 0);
    const { error } = await c.from('attend_records')
      .update({ taken_at: when.toISOString() }).eq('id', recId);
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'You do not have permission to change a time.' : tidyAttend(error.message));
    return when.toISOString();
  }

  async function attendManual(day, kind, personId, hhmm, by, night){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const t = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!t) throw new Error('A time like 09:05.');
    const h = +t[1], m = +t[2];
    if (h > 23 || m > 59) throw new Error('A time like 09:05.');
    const when = new Date(day + 'T00:00:00');
    when.setHours(h, m, 0, 0);
    /* A NIGHT SHIFT ENDS THE NEXT MORNING. Its clock-out is filed on the
       shift's own day (so the two stay a pair) but at the real time, which
       is tomorrow when it reads earlier than noon. */
    if (night && kind === 'out' && h < 12) when.setDate(when.getDate() + 1);
    const id = (night ? 'N' : 'M') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const { error } = await c.from('attend_records').insert({
      id, day, kind, taken_at: when.toISOString(), geo: '',
      photo: '', photo_data: '', members: [personId],
      /* M: is read back by the page the way D: is - it is what makes a typed
         row say "entered by the office" rather than name a phone */
      ref: (night ? 'N:' : 'M:') + (by || 'office')
    });
    if (error) throw new Error(tidyAttend(error.message));
    return id;
  }

  /* ---------------------------------------------------- the device link

     No session on this path. The token in the address is checked inside a
     security definer function, which is the only thing an unsigned caller can
     reach - it files a photograph and returns whether that worked, and there
     is no way through it to a record, a name or another device. */
  async function attendSubmit(token, kind, geo, photo){
    const c = await client(); if (!c) throw new Error('No connection just now.');
    const { data, error } = await c.rpc('attend_submit',
      { p_token: token, p_kind: kind, p_geo: geo || '', p_photo: photo });
    if (error) throw new Error(/function .*attend_submit|schema cache/i.test(error.message)
      ? 'Attendance is not switched on yet – run migration 019.' : error.message);
    return data;
  }
  async function attendDeviceToday(token){
    const c = await client(); if (!c) return null;
    const { data, error } = await c.rpc('attend_device_today', { p_token: token });
    if (error) return null;
    return data;
  }

  /* A stretch of days, for the monthly exports. Deliberately without the
     photographs: a month of them is tens of megabytes and the export writes
     times and names, not faces. */
  async function attendRange(from, to){
    const c = await client(); if (!c) return { records: [], error: 'offline' };
    const { data, error } = await c.from('attend_records')
      .select('id,day,kind,taken_at,geo,members,ref')
      .gte('day', from).lte('day', to).order('taken_at');
    if (error) return { records: [], error: tidyAttend(error.message) };
    return { records: (data || []).map(r => ({
      id: r.id, date: r.day, kind: r.kind, ts: new Date(r.taken_at).getTime(),
      geo: r.geo || '', photo: '', members: r.members || [], ref: r.ref || ''
    })), error: null };
  }
  async function attendLeaveRange(from, to){
    const c = await client(); if (!c) return { leave: [], error: 'offline' };
    const { data, error } = await c.from('attend_leave')
      .select('day,person,label,note,booking').gte('day', from).lte('day', to);
    if (error) return { leave: [], error: tidyAttend(error.message) };
    return { leave: (data || []).map(l => ({ day: l.day, person: l.person,
      label: l.label || 'Leave', note: l.note || '', booking: l.booking || '' })), error: null };
  }

  /* -------------------------------------------------- getting rid of a photo

     Two different acts, and it matters which one is meant. Clearing the
     picture keeps the record: the time, the place and the names ticked on it
     stay, so the sheet for that day still adds up - all that goes is the face,
     which is the part there is no reason to keep once the month is closed.
     Deleting the record takes the day's evidence with it, and is for the photo
     that should never have been filed. Both are the owner's alone. */
  async function attendClearPhoto(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_records')
      .update({ photo_data: '', photo: '' }).eq('id', id);
    if (error) throw new Error(tidyPhoto(error.message));
  }
  async function attendDropRecord(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_records').delete().eq('id', id);
    if (error) throw new Error(tidyPhoto(error.message));
  }
  /* The housekeeping one: everything older than a date loses its picture. The
     rows are left where they are, so an old month still exports. */
  async function attendClearBefore(day){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { data, error } = await c.from('attend_records')
      .update({ photo_data: '', photo: '' })
      .lt('day', day).neq('photo_data', '').select('id');
    if (error) throw new Error(tidyPhoto(error.message));
    return (data || []).length;
  }
  function tidyPhoto(m){
    return /row-level security|permission|only the owner/i.test(m)
      ? 'Only Sithara or an office admin can remove a photograph.' : tidyAttend(m);
  }

  /* Who is on leave, for one day. A mark rather than a record: it says the
     office knew in advance, and it is the difference between an empty row that
     is accounted for and one that is not. */
  async function attendLeave(day){
    const c = await client(); if (!c) return { leave: [], error: 'offline' };
    const { data, error } = await c.from('attend_leave')
      .select('day,person,label,note,booking').eq('day', day);
    if (error) return { leave: [], error: tidyAttend(error.message) };
    return { leave: (data || []).map(l => ({ day: l.day, person: l.person,
      label: l.label || 'Leave', note: l.note || '', booking: l.booking || '' })), error: null };
  }

  /* One act of booking, however many days it covers. The id is made here
     rather than by the database because the days are written in one upsert
     and they all have to carry the same one. */
  function bookingId(){
    return 'lv-' + Date.now().toString(36) + '-' +
           Math.random().toString(36).slice(2, 8);
  }

  async function attendSetLeave(day, person, on, note){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!on){
      const { error } = await c.from('attend_leave').delete().eq('day', day).eq('person', person);
      if (error) throw new Error(tidyAttend(error.message));
      return;
    }
    /* A single day ticked on the sheet is still a booking - of one day. It
       gets an id like any other so nothing in the table is ever without one. */
    const { error } = await c.from('attend_leave')
      .upsert({ day, person, label: 'Leave', note: note || '', booking: bookingId() },
              { onConflict: 'day,person' });
    if (error) throw new Error(tidyAttend(error.message));
  }

  /* A stretch of days off, written in one go. Somebody says on Friday that
     they are away all next week, and that is one act by the office even though
     it is five rows. */
  async function attendSetLeaveRange(days, person, note, label){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    /* The kind of leave, when the office says which. Older callers pass three
       arguments and keep the plain word they always wrote. */
    const kind = String(label || 'Leave').trim().slice(0, 40) || 'Leave';
    const booking = bookingId();
    const rows = (days || []).map(day => ({ day, person, label: kind, note: note || '', booking }));
    if (!rows.length) return { booking: '', days: 0 };
    const { error } = await c.from('attend_leave').upsert(rows, { onConflict: 'day,person' });
    if (error) throw new Error(tidyAttend(error.message));
    return { booking, days: rows.length };
  }

  /* Every day of one booking, whatever months it runs across. The screen only
     ever holds a month, so the question "how much am I about to cancel" has to
     be asked of the table rather than of what happens to be rendered. */
  async function attendBooking(booking){
    const c = await client(); if (!c) return { days: [], error: 'offline' };
    if (!booking) return { days: [], error: null };
    const { data, error } = await c.from('attend_leave')
      .select('day,person,label,note').eq('booking', booking).order('day');
    if (error) return { days: [], error: tidyAttend(error.message) };
    return { days: data || [], error: null };
  }

  /* The true span of each of a set of bookings, in one query. The month view
     holds a month, so without this a booking that runs past the edge would be
     drawn as the part that fits - which is the half-truth the booking id was
     added to get rid of. Cheap enough to ask for every render. */
  async function attendBookingSpans(ids){
    const c = await client(); if (!c) return { spans: {}, error: 'offline' };
    const want = (ids || []).filter(Boolean);
    if (!want.length) return { spans: {}, error: null };
    const { data, error } = await c.from('attend_leave')
      .select('day,booking').in('booking', want).order('day');
    if (error) return { spans: {}, error: tidyAttend(error.message) };
    const spans = {};
    (data || []).forEach(r => {
      const s = spans[r.booking] || (spans[r.booking] = { from: r.day, to: r.day, n: 0 });
      if (r.day < s.from) s.from = r.day;
      if (r.day > s.to) s.to = r.day;
      s.n++;
    });
    return { spans, error: null };
  }

  /* Cancelling is one delete on the booking id. No day list, so no way for it
     to remove only the part that was on screen. */
  async function attendClearBooking(booking){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!booking) throw new Error('That leave has no booking on it.');
    const { error } = await c.from('attend_leave').delete().eq('booking', booking);
    if (error) throw new Error(tidyAttend(error.message));
  }

  async function attendClearLeaveRange(days, person){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!(days || []).length) return;
    const { error } = await c.from('attend_leave').delete().in('day', days).eq('person', person);
    if (error) throw new Error(tidyAttend(error.message));
  }

  /* The links themselves, owner only. Making one is a row; the address is
     built from it on the page, because the token is the whole of the secret
     and it should exist in as few places as possible. */
  async function attendDevices(){
    const c = await client(); if (!c) return { devices: [], error: 'offline' };
    const { data, error } = await c.from('attend_devices')
      .select('id,label,token,active,last_used').order('created_at');
    if (error) return { devices: [], error: tidyAttend(error.message) };
    return { devices: (data || []).filter(d => d.active), error: null };
  }
  function freshToken(){
    const bytes = new Uint8Array(18); crypto.getRandomValues(bytes);
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function attendMakeDevice(label){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const token = freshToken();
    const id = 'd' + Date.now().toString(36);
    const { error } = await c.from('attend_devices').insert({ id, label: label || '', token });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara or an office admin can make the link.' : tidyAttend(error.message));
    return { id, label, token };
  }

  /* Rotating is how somebody loses access. There is one link and everybody
     holds it, so the only way to take it back from a person who has left is
     to take it back from all of them and hand the rest a new one.

     The row keeps its id and only the token changes. That matters: a clock-in
     is stamped 'C:<device id>:<person>', so every record ever filed still
     points at this row afterwards. Nothing already written moves, and nothing
     already written is lost. The old token stops working the instant this
     returns, because every device call looks the row up BY token and the old
     one now matches nothing. */
  async function attendRotateDevice(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!id) throw new Error('There is no link to rotate.');
    const token = freshToken();
    const { error } = await c.from('attend_devices')
      .update({ token, last_used: null }).eq('id', id);
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara can rotate the link.' : tidyAttend(error.message));
    return { id, token };
  }
  async function attendDropDevice(id){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_devices').update({ active: false }).eq('id', id);
    if (error) throw new Error(tidyAttend(error.message));
  }

  async function attendName(id, members){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('attend_records').update({ members }).eq('id', id);
    if (error) throw new Error(tidyAttend(error.message));
  }
  /* The payload goes through rather than being swallowed: a photograph
     arriving is worth a sound, and a photograph being renamed is not, so the
     page has to be able to tell the two apart. */
  async function attendSubscribe(fn){
    const c = await client(); if (!c) return;
    /* ATTENDANCE IS LEFT ALONE, DELIBERATELY. It is the one channel here
       that already does the right thing: p => fn(p) hands the payload on,
       and the tool patches the record it names instead of re-reading the
       month. Putting it through liveChannel would COALESCE those events -
       and a coalesced payload is a discarded payload, because only one of
       a burst could survive. It would take the tool that already patches
       and make it refetch.

       What it is missing is only the teardown, which is a smaller change
       to a tool nobody has asked me to open. Noted rather than done. */
    c.channel('attend_live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attend_records' }, p => fn(p))
      .subscribe();
  }
  /* The Inbox's history (migration 082): one line per change, written by triggers on the attendance
     tables, never updated or deleted. Newest first, a page at a time; "before" is the id of the oldest
     line already shown. */
  function actRow(r){ return { id: Number(r.id), at: r.at, action: r.action, kind: r.kind, name: r.name || '',
    detail: r.detail || '', day: r.day || '', ref: r.ref || '', by: r.actor_name || '' }; }
  async function attendActivity(o){
    const c = await client(); if (!c) return { rows: [], more: false, error: 'offline' };
    const lim = Math.min(Math.max(+((o && o.limit) || 60), 1), 200), before = o && o.before;
    let q = c.from('attend_activity').select('id,at,actor_name,action,kind,name,detail,day,ref')
      .order('id', { ascending: false }).limit(lim + 1);
    if (before) q = q.lt('id', before);
    const { data, error } = await q;
    if (error) return { rows: [], more: false, error: /does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'The inbox history is not switched on yet \u2013 run migration 082.' : tidyAttend(error.message) };
    const rows = (data || []).map(actRow);
    return { rows: rows.slice(0, lim), more: rows.length > lim, error: null };
  }
  /* New lines as they are written. Every insert is handed on as it comes - one line each, nothing to
     coalesce - which is why this is a plain channel like attendSubscribe and not liveChannel. */
  async function attendActivitySubscribe(fn){
    const c = await client(); if (!c) return false;
    c.channel('attend_activity_live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'attend_activity' }, p => { if (p && p.new) fn(actRow(p.new)); })
      .subscribe();
    return true;
  }
  /* Tooway Warehouse's Inbox (migration 084): one line per change, written by triggers on the warehouse tables and
     never updated or deleted - the same shape as the attendance one above. Newest first, a page at a time. */
  function whActRow(r){ return { id: Number(r.id), at: r.at, action: r.action, kind: r.kind, note_kind: r.note_kind || '',
    name: r.name || '', detail: r.detail || '', ref: r.ref || '', qty: r.qty == null ? null : Number(r.qty), by: r.actor_name || '' }; }
  async function whActivity(o){
    const c = await client(); if (!c) return { rows: [], more: false, error: 'offline' };
    const lim = Math.min(Math.max(+((o && o.limit) || 80), 1), 200), before = o && o.before;
    let q = c.from('wh_activity').select('id,at,actor_name,action,kind,note_kind,name,detail,ref,qty')
      .order('id', { ascending: false }).limit(lim + 1);
    if (before) q = q.lt('id', before);
    const { data, error } = await q;
    if (error) return { rows: [], more: false, error: /does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'The inbox history is not switched on yet \u2013 run migration 084.' : error.message };
    const rows = (data || []).map(whActRow);
    return { rows: rows.slice(0, lim), more: rows.length > lim, error: null };
  }
  async function whActivitySubscribe(fn){
    const c = await client(); if (!c) return false;
    c.channel('wh_activity_live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'wh_activity' }, p => { if (p && p.new) fn(whActRow(p.new)); })
      .subscribe();
    return true;
  }
  /* Work notes (migration 083): what each person did, one note per person per day. Read for a span of
     days - the day being shown, or an export's range - and written one at a time; an empty note takes
     it off. Every change is also kept in the Inbox's history by a trigger. */
  /* NIGHT SHIFTS (092). A person marked for the night on a day; the night's
     own clock in and out are typed stamps with an N: reference. Before 092
     is run this reads as no nights at all rather than failing the page. */
  /* note is 093 and 092 is not. Asking for a column that is not there fails
     the whole read, so an install with 092 alone would lose its nights the
     moment this started asking for notes - a later migration must not take
     an earlier one's feature down. The note is dropped from the select and
     the read is done again instead; the nights come back without notes. */
  async function attendNights(from, to){
    const c = await client(); if (!c) return { nights: [], error: 'offline' };
    const read = cols => c.from('attend_night').select(cols).gte('day', from).lte('day', to || from);
    let { data, error } = await read('day,person,note');
    if (error && /note/i.test(error.message)) ({ data, error } = await read('day,person'));
    if (error) return { nights: [], error: /does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'Night shifts are not switched on yet \u2013 run migration 092.' : tidyAttend(error.message) };
    return { nights: (data || []).map(r => ({ day: r.day, person: r.person, night: true, note: r.note || '' })), error: null };
  }
  async function attendSetNightNote(day, person, note){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const t = String(note == null ? '' : note).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) throw new Error('That is not a day.');
    if (!person) throw new Error('Whose note is it?');
    if (t.length > 1000) throw new Error('A night note is at most 1000 characters.');
    /* update, never upsert: the note belongs to a night that is already
       marked, and an upsert here would quietly create the night itself */
    const { error } = await c.from('attend_night').update({ note: t || null }).eq('day', day).eq('person', person);
    if (error) throw new Error(/note/i.test(error.message) && /does not exist|schema cache|could not find/i.test(error.message)
      ? 'Night notes are not switched on yet \u2013 run migration 093.' : tidyAttend(error.message));
  }
  async function attendSetNight(day, person, on){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    if (!on){
      const { error } = await c.from('attend_night').delete().eq('day', day).eq('person', person);
      if (error) throw new Error(tidyAttend(error.message));
      return;
    }
    const { error } = await c.from('attend_night').upsert({ day, person }, { onConflict: 'day,person' });
    if (error) throw new Error(/does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'Night shifts are not switched on yet \u2013 run migration 092.' : tidyAttend(error.message));
  }
  async function attendWork(from, to){
    const c = await client(); if (!c) return { notes: [], error: 'offline' };
    const { data, error } = await c.from('attend_work').select('day,person,note,updated_at')
      .gte('day', from).lte('day', to || from).order('day', { ascending: true });
    if (error) return { notes: [], error: /does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'Work notes are not switched on yet \u2013 run migration 083.' : tidyAttend(error.message) };
    return { notes: (data || []).map(r => ({ day: r.day, person: r.person, note: r.note || '', at: r.updated_at })), error: null };
  }
  async function attendSetWork(day, person, note){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const t = String(note == null ? '' : note).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) throw new Error('That is not a day.');
    if (!person) throw new Error('Whose note is it?');
    if (t.length > 1000) throw new Error('A work note is at most 1000 characters.');
    const q = t
      ? c.from('attend_work').upsert({ day, person, note: t, updated_at: new Date().toISOString() }, { onConflict: 'day,person' })
      : c.from('attend_work').delete().eq('day', day).eq('person', person);
    const { error } = await q;
    if (error) throw new Error(/does not exist|schema cache|could not find the table/i.test(error.message)
      ? 'Work notes are not switched on yet \u2013 run migration 083.' : tidyAttend(error.message));
  }
  function tidyAttend(m){
    return /does not exist|schema cache|could not find the table/i.test(m)
        ? 'Attendance is not switched on yet – run migration 018.'
      : /jwt|not authenticated|row-level security|permission/i.test(m)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
      : /fetch|network|failed to|timeout/i.test(m)
        ? 'No connection just now. Try again in a moment.'
      : m;
  }

  /* ---------------------------------------------------- the material list

     One row per material code. Paged on the way in, because PostgREST caps a
     response and two and a half thousand rows is past the cap; upserted in
     chunks on the way out, because a few thousand rows of JSON in one request
     is megabytes and it will refuse that too. */
  /* THE SAME GATE AS wh24Load, AND IT NEEDED NO MIGRATION.

     Measured over 24 hours: 88 full walks a day, three pages each, of a
     list of 2,422 rows last written on 5 September. The biggest remaining
     walk count once the other two were gated.

     WHY (count, max(updated_at)) IS EXACT HERE. materialsSave does not set
     updated_at - which is what made this look impossible - but the TABLE
     does. materials_touch_trg is a BEFORE UPDATE trigger that sets
     new.updated_at = now() on every row it touches, and the column
     defaults to now() on insert. An upsert takes the ON CONFLICT DO UPDATE
     path and fires that trigger, so no write lands without moving the
     maximum. The trigger is also unconditional, so it fires even when the
     upsert writes identical values - over-eager, which is the safe
     direction: it can only cause a walk that was not needed, never skip
     one that was.

     A row added or removed moves the count, so the pair stays exact
     whoever moved it. This used to say "materialsSave is the only writer
     and there are no deletes", which stopped being true the day
     materialsWipe was added - and the sentence was the wrong reason even
     then. THE GATE DOES NOT REST ON THERE BEING ONE WRITER. It rests on
     every write moving one half of the pair: an insert or an upsert
     moves max(updated_at) through materials_touch_trg, and a delete
     moves the count. Emptying the table takes it to 0, which can never
     equal a `since.n` that was worth gating on, so the next read walks -
     which is exactly right, because everything it knew is gone.
     One request of about a hundred bytes replaces three pages.

     The stamp is returned ALONGSIDE the rows rather than put on them: the
     row shape { code, desc, type, vendor, attrs } is what materials.js
     fingerprints and what planUpload diffs, and widening it to carry a
     timestamp would change what an upload thinks has changed. */
  async function materialsLoad(opts){
    const c = await client(); if (!c) return { rows: [], error: 'offline' };

    if (opts && opts.since && opts.since.stamp && opts.since.n > 0){
      const probe = await c.from('materials').select('updated_at', { count: 'exact' })
        .order('updated_at', { ascending: false }).limit(1);
      const top = probe.data && probe.data[0];
      if (!probe.error && probe.count === opts.since.n &&
          top && top.updated_at === opts.since.stamp){
        /* rows: null is "nothing moved, keep the ones you have" - never [],
           which would blank a list of 2,422 to save three pages. */
        return { rows: null, stamp: opts.since.stamp, n: opts.since.n,
                 unchanged: true, error: null };
      }
    }

    const PAGE = 1000; let from = 0, out = [];
    for(;;){
      const { data, error } = await c.from('materials')
        .select('code,descr,type,vendor,attrs,updated_at')
        .order('code').range(from, from + PAGE - 1);
      if (error) return { rows: [], error:
        /does not exist|schema cache|could not find the table/i.test(error.message)
          ? 'The material list is not switched on yet – run migration 017.'
        : /jwt|not authenticated|row-level security|permission/i.test(error.message)
          ? 'Your sign-in has run out. Reload the page and sign in again.'
        : /fetch|network|failed to|timeout/i.test(error.message)
          ? 'No connection just now. Try again in a moment.'
        : error.message };
      out = out.concat(data || []);
      if (!data || data.length < PAGE) break;
      from += PAGE;
    }
    /* descr on the wire, desc in the page: `desc` is a reserved word in
       PostgREST's ordering syntax and naming a column after it is a trap. */
    let stamp = null;
    out.forEach(r => { if (r.updated_at && (!stamp || r.updated_at > stamp)) stamp = r.updated_at; });
    return { stamp, n: out.length,
             rows: out.map(r => ({ code: r.code, desc: r.descr || '', type: r.type || '',
                                   vendor: r.vendor || '', attrs: r.attrs || {} })),
             at: out.length ? out[0].updated_at : null, error: null };
  }

  /* Only what changed. The page works out which rows those are; this writes
     them and nothing else, so re-uploading the same workbook is zero writes
     rather than two and a half thousand. */
  async function materialsSave(rows, onProgress){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const recs = (rows || []).map(r => ({ code: String(r.code), descr: r.desc || '',
                                          type: r.type || '', vendor: r.vendor || '',
                                          attrs: r.attrs || {} }));
    const CHUNK = 400;
    for (let i = 0; i < recs.length; i += CHUNK){
      const { error } = await c.from('materials')
        .upsert(recs.slice(i, i + CHUNK), { onConflict: 'code' });
      if (error) throw new Error(/row-level security|permission/i.test(error.message)
        ? 'Only Sithara can upload the material list.' : error.message);
      if (onProgress) onProgress(Math.min(i + CHUNK, recs.length), recs.length);
    }
    return recs.length;
  }

  async function materialsSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('materials_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'materials' }, hit)
        .subscribe(status),
      fn);
  }

  /* --------------------------------------------- emptying the material list

     THE COUNT IS READ, NEVER REMEMBERED. The page asks for it immediately
     before it asks the question, because the number in the question is the
     only thing that makes asking twice worth anything - "delete everything"
     and "delete 2,422 rows" are not the same question, and a number baked
     into the page stops being true the first time somebody uploads.

     head: true is the whole point: the server counts and sends the count in
     a header, no rows at all. One request, a few hundred bytes, against a
     list whose full walk is three pages. */
  async function materialsCount(){
    const c = await client(); if (!c) return { n: null, error: 'offline' };
    const { count, error } = await c.from('materials')
      .select('code', { count: 'exact', head: true }).or(everyRow('code'));
    if (error) return { n: null, error:
      /does not exist|schema cache|could not find the table/i.test(error.message)
        ? 'The material list is not switched on yet - run migration 017.'
      : /jwt|not authenticated|row-level security|permission/i.test(error.message)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
      : error.message };
    return { n: count || 0, error: null };
  }

  /* ROWS, AND NOTHING ELSE.

     No storage bucket, no second table, no meta row. There is no meta row
     to forget: materials keeps its stamp in updated_at ON THE ROWS, which
     is the whole reason materialsLoad can gate on (count, max(updated_at))
     without a migration. Emptying the table therefore moves both halves of
     that pair by itself - count goes to 0 - and the next gated read falls
     through to a full walk on its own, which is what it should do.

     THE COUNT AND THE DELETE SAY "EVERY ROW" THE SAME WAY. PostgREST
     refuses a DELETE with no filter at all, which is the right default, so
     the delete has to spell out that it means all of them. It used to spell
     it .not('code','is',null) while the count carried no filter at all, and
     two different spellings of the same intention is exactly how the site
     list came to delete one set of rows and count another.

     They cannot disagree here today - code is the primary key, so a null
     one cannot exist and the two spellings pick out the same 1,846 rows.
     That is an invariant of the schema, though, not of this function, and
     nothing in this file said so. everyRow() is the same "is null or is not
     null" the datasets use: one predicate, written once, passed to both, so
     the question the page asks and the delete it performs cover the same
     rows by construction rather than by coincidence.

     IT RETURNS WHAT THE SERVER DELETED, not what the caller expected. RLS
     on this table is "for all using (is_owner())", so a signed-in reader
     who is not the owner does not get an error here - the rows are simply
     not visible to the DELETE and the count comes back 0. The page says
     the number that comes back, so a refusal reads as a refusal rather
     than as a success. */
  async function materialsWipe(){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error, count } = await c.from('materials')
      .delete({ count: 'exact' }).or(everyRow('code'));
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara can empty the material list.' : error.message);
    return count || 0;
  }

  /* ------------------------------------------------- the field reference

     Vendor commands, logins and the UMPT passwords. One row holding one JSON
     document - see the note at the top of supabase/013_field_config.sql for
     why none of it is a file in this repository. */
  async function fieldConfigLoad(){
    const c = await client(); if (!c) return { doc: null, error: 'offline' };
    const { data, error } = await c.from('field_config').select('doc,updated_at')
      .eq('id', 'main').maybeSingle();
    if (error) return { doc: null, error:
      /does not exist|schema cache|could not find the table/i.test(error.message)
        ? 'The reference is not switched on yet. Sithara has one step left to do.'
      : /jwt|not authenticated|row-level security|permission/i.test(error.message)
        ? 'Your sign-in has run out. Reload the page and sign in again.'
      : /fetch|network|failed to|timeout/i.test(error.message)
        ? 'No connection just now. Try again in a moment.'
      : error.message };
    /* no row at all is not a failure - it is an empty reference waiting to be
       seeded, and it should read as empty rather than as broken */
    return { doc: data ? (data.doc || []) : [], at: data ? data.updated_at : null, error: null };
  }

  async function fieldConfigSave(doc){
    const c = await client(); if (!c) throw new Error('Not connected just now.');
    const { error } = await c.from('field_config')
      .upsert({ id: 'main', doc }, { onConflict: 'id' });
    if (error) throw new Error(/row-level security|permission/i.test(error.message)
      ? 'Only Sithara can change the reference.' : error.message);
  }

  async function fieldConfigSubscribe(fn){
    const c = await client(); if (!c) return;
    return liveChannel(
      (hit, status) => c.channel('field_config_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'field_config' }, hit)
        .subscribe(status),
      fn);
  }

  /* libSource(): which copy actually served, for a check or a console */
  function libSource(){ return libPromise ? (libUsedFallback ? "jsdelivr" : "vendored") : "not loaded yet"; }
  window.DB = { configured, libSource, client, session, signIn, signUp, signOut, onAuth, emailForUsername, myProfile, setUsername,
                fieldConfigLoad, fieldConfigSave, fieldConfigSubscribe,
                materialsLoad, materialsSave, materialsSubscribe,
                materialsCount, materialsWipe, datasetCount, datasetWipe,
                trackVisit, trackSignIn, insightSummary, insightDaily, insightBy, insightDevices,
                revokeDevice, unrevokeDevice, revokedAt, myVisitor,
                attendPeople, attendAddPerson, attendRemovePerson, attendDay, attendPhoto,
                attendSites, attendSiteSave, attendSiteRemove,
                attendHolidays, attendHolidaySave, attendHolidayRemove,
                attendEditPerson,
                attendFile, attendName, attendSubscribe, attendActivity, attendActivitySubscribe, attendWork, attendSetWork, attendNights, attendSetNight, attendSetNightNote,
                whActivity, whActivitySubscribe,
                attendSubmit, attendDeviceToday, attendDevices, attendMakeDevice, attendDropDevice,
                attendRotateDevice,
                attendLeave, attendSetLeave, attendRange, attendLeaveRange,
                attendSetLeaveRange, attendClearLeaveRange, attendManual, attendRetime,
                attendBooking, attendClearBooking, attendBookingSpans,
                attendClearPhoto, attendDropRecord, attendClearBefore,
                featureLocks, setFeatureLock, setFeatureAudiences, onFeatureLocks,
                seasons, seasonSave, AUDIENCES,
                teamLoad, teamActivity, teamAddGroup, teamRenameGroup, teamDeleteGroup,
                teamSavePerson, teamDeletePerson, teamVerify, teamSaveVehicle, teamDeleteVehicle,
                teamSubscribe, teamNextSort: nextSort, teamApplyImport,
                gateGet, gateSet,
                designFingerprints, designLoad, designPublish, designBatches, designSubscribe,
                esnList, esnSave, esnDelete, esnUpload, esnLink, esnSubscribe,
                swapList, swapSave, swapDelete, swapDropFiles, swapUpload, swapLink, swapSubscribe,
                whLoad, whInbound, whOutbound, whNext, whSetSN, whRename, whPin, whMin,
                whAddLookup, whAddMaterial, whSubscribe,
                whDeleteNote, whDeleteItem, whUpdateNote, whDeleteLine, whUpdateItem, whReturn, whReconcile, whFixCode, whMarkReconciled, whDeleteLookup, whRenameLookup,
                WH24_LIST: WH24_LIST, WH24_HEAVY: WH24_HEAVY, wh24Narrow: wh24Narrow,
                goalsLoad: goalsLoad, goalsWrite: goalsWrite, goalsRemove: goalsRemove,
                goalsCurrency: goalsCurrency, goalsSubscribe: goalsSubscribe,
                puProjects, puReports, puPayload, puSites,
                puSaveProject, puSaveReport, puDeleteProject, puDeleteReports, puSubscribe,
                PU_PROJ_COLS: PU_PROJ_COLS, PU_REP_META: PU_REP_META,
                wh24Load, wh24Publish, wh24Mark, wh24Subscribe, wh24Checked, wh24NoteCheck,
                wh24Moves, wh24Runs, wh24NoteRun,
                wh24PutDoc, wh24DocLink, wh24DocPath,
                lyricList, lyricGet, lyricSave, lyricDelete, lyricUpload, lyricLink, LYRIC_MAX,
                load, publish, subscribe,
                publishBook, loadBook, subscribeBook,
                listTodos, addTodo, updateTodo, setTodoDone, removeTodo, subscribeTodos,
                restoreTodo, listRemovedTodos, purgeRemoved,
                cacheSet, cacheGet };
})();
