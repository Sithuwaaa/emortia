/* migrations-live.js - does the DATABASE have this migration, or only
   the repository?

     node tools/_lib/migrations.test.js --live

   WHY THIS EXISTS, in one sentence each way round:

     054 sat unrun for a day while the guard that validated it was green,
     because every guard in this repository reads files.

     Then, a day later, 054 was reported as still outstanding when it had
     been live for hours - the same blind spot, pointing the other way.

   Both were wrong, both were confident, and neither could have been
   caught by anything in the suite, because nothing in the suite had ever
   asked the database a question.

   WHAT IT CHECKS. A migration that creates a table or a column is
   already covered - migrations.js probes for it. The gap is the
   function-only migration, which creates nothing to probe. So for each
   function this takes MARKER LINES out of the newest definition in the
   repository - lines long and specific enough to belong to that version
   and no other - and asserts the live pg_proc.prosrc carries at least
   one of them.

   ONE RULE, IN ONE PLACE. The marker rule used to live here as well as
   in migration-status.js, and the two drifted: this copy still took the
   first candidate line, compared it raw, and looked at whichever
   overload pg_proc returned last. All three were wrong, and the wrong
   answers were live rather than theoretical - attend_log,
   attend_work_log and wh_log were all reported behind today while being
   fully up to date, because 086 substitutes an expression into those
   bodies after they are created, so a line read from the committed .sql
   is not in the live body and never will be.

   So the derivation is imported from migration-status.js now and is not
   restated here. Four properties come with it, each the fix for a real
   wrong answer:

     SEVERAL MARKERS, MATCHED ON ANY. One line is enough to be defeated
     by a single substitution. Every candidate is absent from every
     earlier version, so any one of them still proves recency.

     ABSENT THE WAY THE QUERY LOOKS FOR IT. A candidate must not appear
     as a substring of an earlier body with whitespace collapsed, which
     is the comparison actually made. Fourteen markers in this repository
     passed the old exact-line test and would have matched an older live
     function.

     NORMALISED BEFORE COMPARING. prosrc comes back with carriage returns
     in it and wrapped differently from the file. A raw `includes` on a
     trimmed line fails on both, which reads as "behind" and is not.

     EVERY OVERLOAD. track_signin exists twice. Keeping one row per name
     meant comparing against whichever one came back last.

   WHY IT CANNOT GATE CI. It needs credentials, and a public repository
   is the last place to put them. Run it either side of applying a
   migration; with no token it exits 2, which the runner reads as a
   declared skip rather than a pass.

   It asks through the Supabase management API because pg_proc is not in
   the public schema and PostgREST will not serve it. Nothing is
   installed for this: one HTTPS POST. */

'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const S = require('./migration-status.js');

const ROOT = path.join(__dirname, '..', '..');
const SQLDIR = path.join(ROOT, 'supabase');

/* ---- the markers, from the files ------------------------------------

   A MARKER HAS TO PROVE RECENCY, NOT JUST IDENTITY, and the first
   version of this got that wrong in a way worth recording. It picked any
   line unique among the latest definitions - which for most functions
   was the `declare` line. But a declare line is usually identical in the
   version before it, so a database still running 056 would have matched
   a marker taken from 057 and been reported up to date. The guard would
   have been confidently wrong in exactly the direction it exists to
   prevent.

   So a marker must appear in the LAST definition and in NONE of the
   earlier ones. That is the only property that answers the question
   being asked: is the database running THIS version, or an older one?
   migration-status.js works that out per migration file; here the file
   that matters is simply the last one to define each function. */
function markers() {
  const defs = S.functionDefs();
  const owners = S.commentOwnership();
  const drops = S.dropOwnership();
  const cache = new Map();
  const evidence = f => {
    if (!cache.has(f)) cache.set(f, S.evidenceFor(
      f, fs.readFileSync(path.join(SQLDIR, f), 'utf8'), defs, owners, drops));
    return cache.get(f);
  };

  const out = [];
  for (const [fn, v] of defs) {
    const last = v[v.length - 1];
    const item = evidence(last.file).find(e => e.kind === 'function' && e.name === fn);
    const want = (item && item.want) || [];
    out.push({
      fn, from: last.file, versions: v.length, markers: want,
      /* kept for the one-line report, and because a single name reads
         better in output than an array of five */
      marker: want[0] || null,
      why: want.length ? null
        : (v.length > 1
           ? 'every line in it also appears in an earlier version, so no line can tell them apart'
           : 'no line in it is long enough to be a marker')
    });
  }
  return out;
}

/* Candidate lines: executable body only. Comments are out because they
   get copied forward verbatim; so is the function header, because
   "language plpgsql security definer set search_path = public as $$" is
   the same in every function in this repository and would match any of
   them - a marker that matches anything proves nothing.

   This is migration-status.js's own filter, re-exported rather than
   written again. attend_names is why the header lines matter and not
   only as a tidiness: it is `language sql`, so prosrc holds its body
   alone and a header line could never have matched. */
const lines = S.bodyLines;

/* ---- asking the database -------------------------------------------- */

function projectRef() {
  if (process.env.SUPABASE_PROJECT_REF) return process.env.SUPABASE_PROJECT_REF;
  try {
    const cfg = fs.readFileSync(path.join(__dirname, 'supabase-config.js'), 'utf8');
    const m = cfg.match(/https:\/\/([a-z0-9]+)\.supabase\.co/);
    if (m) return m[1];
  } catch (e) {}
  return null;
}

function query(sql, token, ref) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query: sql });
    const req = https.request({
      host: 'api.supabase.com', method: 'POST',
      path: '/v1/projects/' + ref + '/database/query',
      headers: { 'Authorization': 'Bearer ' + token,
                 'Content-Type': 'application/json',
                 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let t = '';
      res.on('data', d => t += d);
      res.on('end', () => {
        if (res.statusCode !== 200 && res.statusCode !== 201)
          return reject(new Error('HTTP ' + res.statusCode + ': ' + t.slice(0, 200)));
        try { resolve(JSON.parse(t)); } catch (e) { reject(new Error('unreadable reply: ' + t.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/* The question, kept here so it can be read, checked and pasted into the
   SQL Editor by hand when there is no token. Public schema only: a
   function of the same name in another schema is a different function,
   and every overload, because keeping one row per name is how the wrong
   track_signin got compared. */
function liveSql(names) {
  return 'select n.nspname, p.proname, p.prosrc'
       + ' from pg_proc p join pg_namespace n on n.oid = p.pronamespace'
       + " where n.nspname = 'public' and p.proname in ("
       + names.map(n => "'" + n.replace(/'/g, "''") + "'").join(',') + ')';
}

/* yes - one of its markers is in some overload of the live function
   old - the function is there and carries none of them
   gone - no function of that name in the public schema
   ?   - nothing in the file can tell this version from the one before */
function judge(m, srcs) {
  if (!m.markers.length) return { v: '?', say: m.why };
  if (!srcs || !srcs.length) return { v: 'gone', say: 'is NOT IN THE DATABASE AT ALL' };
  const flat = srcs.map(S.flat);
  for (const mk of m.markers) {
    const f = S.flat(mk);
    if (flat.some(s => s.includes(f)))
      return { v: 'yes', say: srcs.length > 1 ? '(' + srcs.length + ' overloads)' : '' };
  }
  return { v: 'old', say: 'the database is running an OLDER version than ' + m.from };
}

async function main() {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const ref = projectRef();
  const M = markers();

  console.log('--- is the database running what the repository says? ---');
  console.log('  functions to check: ' + M.length
    + ', with a usable marker: ' + M.filter(m => m.markers.length).length);

  if (!token || !ref) {
    console.log('');
    console.log('COULD NOT RUN - no credentials.');
    console.log('  Set SUPABASE_ACCESS_TOKEN (a personal access token) to run this.');
    console.log('  It is deliberately not available in CI: this repository is public,');
    console.log('  and a guard that reads the database needs something CI must not have.');
    console.log('  Run it either side of applying a migration.');
    console.log('');
    console.log('  With no token to hand, this is the query to paste into the SQL');
    console.log('  Editor; compare each prosrc against the markers in the files.');
    process.exit(2);
  }

  const names = [...new Set(M.map(m => m.fn))];
  let rows;
  try { rows = await query(liveSql(names), token, ref); }
  catch (e) {
    console.log('\nCOULD NOT RUN - ' + e.message);
    process.exit(2);
  }
  const live = new Map();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    const k = r.proname;
    if (!live.has(k)) live.set(k, []);
    live.get(k).push(r.prosrc || '');
  }

  let pass = 0, fail = 0, unknown = 0;
  for (const m of M) {
    const r = judge(m, live.get(m.fn));
    if (r.v === 'yes') { pass++; console.log('  ok   ' + m.fn + '  (' + m.from + ') ' + r.say); continue; }
    if (r.v === '?') { unknown++; console.log('  ?    ' + m.fn + '  (' + m.from + ') - ' + r.say); continue; }
    fail++;
    console.log('FAIL ' + m.fn + '  ' + r.say);
    if (r.v === 'old') console.log('       none of ' + m.markers.length
      + ' marker line(s) is in it, first: ' + m.markers[0].slice(0, 90));
  }

  console.log('');
  console.log(pass + ' up to date, ' + fail + ' behind or missing, ' + unknown + ' unknown');
  /* the same rule the file-based checker uses: never call a run clean
     while anything is unknown */
  if (unknown) console.log('A function with no usable marker cannot be checked, so this run is not clean.');
  console.log('\n' + pass + ' passed, ' + (fail + unknown) + ' failed\n');
  process.exit(fail + unknown ? 1 : 0);
}

module.exports = { markers, lines, liveSql, judge, main };
if (require.main === module) main();
