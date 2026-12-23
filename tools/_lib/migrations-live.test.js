/* migrations-live.test.js - the marker logic, without needing the
   database.

     node tools/_lib/migrations-live.test.js

   The --live check itself needs credentials and cannot run in CI. The
   part that CAN be checked anywhere is the part that was wrong first
   time: how a marker is chosen, and how it is compared. If a marker does
   not distinguish the newest version of a function from the one before
   it, --live will report a stale database as up to date - confidently
   wrong, in the one direction the whole thing exists to prevent. If the
   comparison is too strict, it reports a current database as behind,
   which is the same fault wearing the other hat and is what actually
   happened: attend_log, attend_work_log and wh_log were all called
   behind while fully up to date.

   The derivation now comes from migration-status.js, so these
   assertions are about the two of them agreeing - one rule, checked
   where it is used. */

const fs = require('fs');
const path = require('path');
const { markers, lines, liveSql, judge } = require('./migrations-live.js');
const S = require('./migration-status.js');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

const SQLDIR = path.join(__dirname, '..', '..', 'supabase');
const M = markers();
const by = Object.fromEntries(M.map(m => [m.fn, m]));

console.log('--- how a marker is chosen ---');
console.log('  functions seen: ' + M.length + ', with a usable marker: '
  + M.filter(m => m.markers.length).length + '\n');

/* a scan that found nothing passes everything */
is('the scan found the functions', M.length >= 40, true);
is('it found the ones rewritten more than once',
   M.filter(m => m.versions > 1).length >= 5, true);

/* ---- the property that matters ---- */
{
  /* Every marker must be absent from EVERY earlier version of its own
     function, tested the way the live comparison tests it: as a
     substring of the flattened body. The first version of the code
     failed the weaker form of this - it picked declare lines, which are
     usually identical to the version before. The exact-line form of the
     test then passed fourteen markers that DID appear in an earlier
     body once whitespace was collapsed, which is how the live check
     actually looks for them. */
  const files = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  const defs = new Map();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(SQLDIR, f), 'utf8');
    const rx = /create\s+or\s+replace\s+function\s+([a-z_][a-z0-9_]*)\s*\([^)]*\)([\s\S]*?)\$\$;/gi;
    let m;
    while ((m = rx.exec(sql))) {
      const k = m[1].toLowerCase();
      if (!defs.has(k)) defs.set(k, []);
      defs.get(k).push(m[2]);
    }
  }
  const leaky = [];
  for (const m of M) {
    if (!m.markers.length) continue;
    const v = defs.get(m.fn) || [];
    let earlier = '';
    for (let i = 0; i < v.length - 1; i++) earlier += ' ' + S.flat(v[i]);
    if (m.markers.some(mk => earlier.includes(S.flat(mk)))) leaky.push(m.fn);
  }
  is('no marker also appears in an older version of its own function', leaky, []);
}

is('a marker is never the function header, which every function shares',
   M.filter(m => m.markers.some(l => /^language\s/i.test(l))).map(m => m.fn), []);
is('a marker is never the dollar quote that opens the body',
   M.filter(m => m.markers.some(l => /^(as\s*)?\$\$/.test(l))).map(m => m.fn), []);
is('a marker is never a comment',
   M.filter(m => m.markers.some(l => l.startsWith('--'))).map(m => m.fn), []);
is('a function with no usable marker says why, rather than passing quietly',
   M.filter(m => !m.markers.length && !m.why).map(m => m.fn), []);

/* ---- ONE LINE IS NOT ENOUGH, and this is the live proof ----

   086 substitutes an expression into these three bodies after they are
   created, so whichever line it rewrote can never be found in prosrc
   again. A single marker landing on that line reports a current
   function as behind, and did. Carrying several, any one of which
   proves recency, is the fix - so each of them has to actually have
   several to carry. */
for (const fn of ['attend_log', 'attend_work_log', 'wh_log']) {
  is(fn + ' is in the scan', !!by[fn], true);
  is(fn + ' carries more than one marker', by[fn].markers.length > 1, true);
}
is('most redefined functions carry more than one marker',
   M.filter(m => m.markers.length > 1).length >= 20, true);

/* ---- the warehouse ones, by name, because they are what this shipped for ---- */
/* NOT PINNED TO A MIGRATION NUMBER. This first read "marked by the
   remarks insert 060 added", and broke the moment 061 re-emitted
   wh_inbound - which is a function that gets re-emitted constantly. A
   test that has to be edited every time the thing it watches changes
   legitimately is a test people learn to edit without reading. What
   actually matters is that the marker comes from the NEWEST definition,
   whichever that is. */
/* I generalised wh_inbound and left the next two pinned, and 062
   re-emitting wh_outbound broke it again one row down - the identical
   trap, in the identical file, an hour later. All three use the rule
   now, and there is no fourth copy to forget. */
const newestFor = fn => fs.readdirSync(SQLDIR)
  .filter(f => /^\d+_.*\.sql$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  .filter(f => new RegExp('create\\s+or\\s+replace\\s+function\\s+' + fn + '\\b', 'i')
    .test(fs.readFileSync(path.join(SQLDIR, f), 'utf8')))
  .pop();

for (const fn of ['wh_inbound', 'wh_outbound', 'wh_update_item', 'wh_delete_note']) {
  is(fn + ' is marked from its newest definition', by[fn].from, newestFor(fn));
  is(fn + ' has a real marker', by[fn].markers.length > 0, true);
}
/* these two have been rewritten more than once, which is the case the
   recency rule exists for - if that ever stops being true the rule is
   no longer being exercised by anything real */
is('wh_outbound has more than one version', by.wh_outbound.versions > 1, true);
is('wh_update_item has more than one version', by.wh_update_item.versions > 1, true);

/* ---- the question it asks the database ---- */
console.log('\n  --- the query ---');
{
  const sql = liveSql(['wh_log', 'track_signin']);
  is('it asks the public schema and not every schema',
     /nspname\s*=\s*'public'/.test(sql), true);
  is('it does not keep one row per name', /limit\s+1/i.test(sql), false);
  is('it asks for the body', /prosrc/.test(sql), true);
  is('a name with a quote in it could not break out',
     liveSql(["o'brien"]).includes("'o''brien'"), true);
}

/* ---- the comparison ---- */
console.log('\n  --- and how the answer is read ---');
{
  const m = { fn: 'f', from: '099.sql', versions: 2, markers: ['select count(*) from wh_items where project = p_project'], why: null };

  is('a body carrying the marker is up to date',
     judge(m, ['begin\n  select count(*) from wh_items where project = p_project;\nend']).v, 'yes');

  /* prosrc comes back with carriage returns in it and wrapped
     differently from the file. A raw includes() fails on both, which
     reads as "behind" and is not. */
  is('carriage returns in the live body do not read as behind',
     judge(m, ['begin\r\n  select count(*)\r\n    from wh_items where project = p_project;\r\nend']).v, 'yes');
  is('different wrapping does not read as behind',
     judge(m, ['select     count(*)   from wh_items\n  where project = p_project']).v, 'yes');

  /* the 086 shape: the marked line is gone from the live body because a
     later migration substituted it, and a second marker saves it */
  const two = { fn: 'f', from: '099.sql', versions: 2, why: null,
    markers: ['coalesce(p_note, current_setting(\'app.note\', true))',
              'insert into attend_log (actor, what) values (auth.uid(), p_what)'] };
  is('one marker substituted away, another still proves it',
     judge(two, ['insert into attend_log (actor, what) values (auth.uid(), p_what);']).v, 'yes');

  /* track_signin exists twice. Keeping one row per name meant comparing
     against whichever came back last, and it read "old". */
  is('any overload carrying the marker is enough',
     judge(m, ['an older body with none of it', 'select count(*) from wh_items where project = p_project']).v, 'yes');
  is('and it says how many it looked at',
     /2 overloads/.test(judge(m, ['nothing', 'select count(*) from wh_items where project = p_project']).say), true);

  is('a body with none of the markers is behind',
     judge(m, ['begin\n  select 1;\nend']).v, 'old');
  is('a function that is not there at all is not called behind',
     judge(m, []).v, 'gone');
  is('a function nothing can distinguish is unknown, not a pass',
     judge({ fn: 'f', from: '099.sql', versions: 2, markers: [], why: 'no line can tell them apart' }, ['anything']).v, '?');
}

/* ---- prove it by breaking ---- */
console.log('\n  --- and the rule, against markers that would not work ---');
{
  /* the exact mistake: a declare line identical in both versions */
  const old = 'declare i wh_items; iid bigint := 1; touches_stock boolean;';
  const neu = old;
  is('a line identical in the previous version is rejected as a marker',
     lines(neu).filter(l => !lines(old).includes(l)), []);
}
{
  const old = 'declare i wh_items;\nif i.drum_cur is distinct from i.drum_upper then';
  const neu = 'declare i wh_items;\nand (i.drum_upper is distinct from i.orig_upper or i.drum_lower is null)';
  const cand = lines(neu).filter(l => l.length >= 40 && !lines(old).includes(l));
  is('a line only the new version has is accepted', cand.length > 0, true);
}
is('the header line is filtered out before anything is chosen',
   lines('language plpgsql security definer set search_path = public as $$\nselect 1;'),
   ['select 1;']);
is('and so is a language sql header, which attend_names has',
   lines('language sql stable security definer set search_path = public as $$\nselect 1;'),
   ['select 1;']);

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
