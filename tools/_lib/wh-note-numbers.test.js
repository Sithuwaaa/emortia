/* wh-note-numbers.test.js - a note number says which kind and which month.

     node tools/_lib/wh-note-numbers.test.js

   WHAT 076 CHANGED. A note was GRN-26-0001: one counter per kind,
   restarting with the year, and the same four-digit padding since 051.
   It is now TW-IBN-26-12-0001 - the kind, the month, and a count that
   starts again at 0001 in every new month.

     TW-IBN   inbound, new stock         kind GRN
     TW-IBR   inbound, coming back       kinds SRN and RTN
     TW-OBS   outbound, to a site        kind OBN, dest site
     TW-OBT   outbound, to a 3rd party   kind OBN, dest party

   THE THREE THINGS THAT ARE EASY TO GET WRONG HERE, which is why this
   file exists rather than a glance at the migration:

   1. THE MONTH MUST COME FROM THE NOTE. Every caller already had the
      note's date in a local d; wh_next did not take it and used
      current_date. Left that way, a reload of a year of history would
      file every note under this month and the month in the number
      would mean nothing. So the date reaching wh_next is asserted at
      each of the three call sites, on their LAST definitions.

   2. DMY MUST NOT BECOME TW-ANYTHING. A dummy serial is recognised by
      its 'DMY-' prefix in four places - twice in the schema, twice in
      the page - and its counter must not be reset either, or the next
      dummy would be a serial that is already on a row. The fall-
      through for a kind that is not a note kind is asserted, and so is
      the reset naming only the four.

   3. THE ONE-ARGUMENT FORM HAD TO GO. wh_next(text) left beside
      wh_next(text, date default …, text default …) makes wh_next('GRN')
      ambiguous and Postgres refuses the call outright - the import
      would stop on its first note with an error about function
      resolution and nothing in the page would explain it.

   AND THE KIND COLUMN DID NOT CHANGE, deliberately. wh_notes.kind is
   still GRN / SRN / OBN / RTN and the page builds a note's type from
   it, so nothing downstream learns a new vocabulary. The only place
   that read the NUMBER is tkCls, picking a colour, and it is checked
   on both shapes below - old notes keep the numbers they were issued
   under, which is the rule 051 set. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SQLDIR = path.join(ROOT, 'supabase');
const W = path.join(ROOT, 'tools', 'warehouse', 'warehouse.js');
const page = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

const files = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
const sqlOf = f => fs.readFileSync(path.join(SQLDIR, f), 'utf8').replace(/\r/g, '');
const ALL = files.map(sqlOf).join('\n');

/* the last definition wins, so that is the one every assertion reads */
function lastDef(fn) {
  let body = null, from = null;
  for (const f of files) {
    const re = new RegExp('create or replace function ' + fn + '\\([^)]*\\)[\\s\\S]*?\\$\\$;', 'i');
    const m = sqlOf(f).match(re);
    if (m) { body = m[0]; from = f; }
  }
  return { body, from };
}
/* comments are prose about what used to be, so they must not be read as
   code that still is */
const code = s => (s || '').replace(/\/\*[\s\S]*?\*\//g, ' ')
  .split('\n').map(l => l.replace(/--.*$/, '')).join('\n');

const nx = lastDef('wh_next');
const N = code(nx.body);

console.log('--- wh_next, as it last stands (' + nx.from + ') ---');
is('it is in 076', nx.from, '076_warehouse_note_numbers.sql');
is('it takes the note date', /wh_next\(k text, d date default current_date/.test(N), true);
is('and the destination, for the two outbound prefixes',
   /dst text default null\)/.test(N), true);
is('the one-argument form is dropped first',
   /drop function if exists wh_next\(text\);[\s\S]*create or replace function wh_next\(k text, d date/
     .test(code(sqlOf('076_warehouse_note_numbers.sql'))), true);
is('it still asks whether the caller may read the tool',
   /may_read\('tool:warehouse'\)/.test(N), true);

console.log('\n--- the four prefixes, and which kind each is ---');
for (const [kind, pfx] of [['GRN', 'IBN'], ['SRN', 'IBR'], ['RTN', 'IBR']])
  is(kind + ' numbers as ' + pfx,
     new RegExp("when '" + kind + "' then '" + pfx + "'").test(N), true);
is('OBN numbers as OBT to a company and OBS otherwise',
   /when 'OBN' then case when dst = 'party' then 'OBT' else 'OBS' end/.test(N), true);
is('and there is no fifth prefix hiding in it',
   [...N.matchAll(/'(IBN|IBR|OBS|OBT)'/g)].map(m => m[1]).sort().join(','),
   'IBN,IBR,IBR,OBS,OBT');

console.log('\n--- per month, and the month is the note\'s own ---');
is('the counter key carries the kind and the month',
   /key := pfx \|\| '-' \|\| to_char\(coalesce\(d, current_date\),'YYMM'\)/.test(N), true);
is('the month row is made the first time it is needed',
   /insert into wh_counters\(kind,n\) values \(key, 0\) on conflict \(kind\) do nothing/.test(N), true);
is('and then taken under the row lock, not raced for',
   /update wh_counters set n = n \+ 1 where kind = key returning n into v/.test(N), true);
is('the number is TW, the prefix, the year, the month and four digits',
   /return 'TW-' \|\| pfx \|\| '-' \|\| to_char\(coalesce\(d, current_date\),'YY-MM'\)\s*\|\| '-' \|\| lpad\(v::text, 4, '0'\)/
     .test(N), true);
is('nothing in the new path reaches for today instead of the note',
   /to_char\(current_date/.test(N), false);
is('and it refuses rather than returning a number it did not get',
   /if v is null then raise exception/.test(N), true);

console.log('\n--- what the number looks like ---');
{
  /* the format, built the way the function builds it, so the shape the
     rest of the system has to cope with is written down once */
  const SHAPE = /^TW-(IBN|IBR|OBS|OBT)-\d{2}-\d{2}-\d{4}$/;
  for (const id of ['TW-IBN-26-12-0001', 'TW-IBR-26-12-0007', 'TW-OBS-27-01-0001', 'TW-OBT-26-12-9999'])
    is(id + ' is a note number', SHAPE.test(id), true);
  for (const id of ['TW-IBN-26-12-001', 'TW-XXX-26-12-0001', 'GRN-26-0001', 'TW-IBN-2612-0001'])
    is(id + ' is not', SHAPE.test(id), false);
}

console.log('\n--- DMY falls through to exactly what it was ---');
is('a kind that is not a note kind takes the old counter',
   /if pfx is null then[\s\S]*?update wh_counters set n = n \+ 1 where kind = k returning n into v/.test(N), true);
is('and the old shape, year and four digits',
   /return k \|\| '-' \|\| to_char\(coalesce\(d, current_date\),'YY'\) \|\| '-' \|\| lpad\(v::text, 4, '0'\)/.test(N), true);
is('it still refuses a counter nobody made',
   /raise exception 'unknown counter %', k/.test(N), true);
{
  /* the prefix is load-bearing in four places, so nothing may rename it */
  is('DMY is still what marks a dummy serial in the page',
     /const isDummy=sn=>\/\^DMY-\/\.test\(sn\|\|''\)/.test(page), true);
  is('and in the schema', (ALL.match(/like 'DMY-%'/g) || []).length >= 2, true);
}

console.log('\n--- the counters that are finished with ---');
{
  const r = code(sqlOf('076_warehouse_note_numbers.sql'))
    .match(/update wh_counters set n = 0 where kind in \([^)]*\);/);
  is('the reset exists', !!r, true);
  is('it names the four that numbered notes',
     r && r[0].includes("'GRN','SRN','OBN','RTN'"), true);
  is('and does NOT name DMY', r && /DMY/.test(r[0]), false);
  is('nor does it touch a monthly row', r && /YYMM|TW-/.test(r[0]), false);
}

console.log('\n--- every caller hands over the note\'s date ---');
{
  /* the three that take a number, on their LAST definitions - a caller
     left behind in an older file would still be the live one */
  const inb = lastDef('wh_inbound'), out = lastDef('wh_outbound'), ret = lastDef('wh_return');
  for (const [name, d] of [['wh_inbound', inb], ['wh_outbound', out], ['wh_return', ret]])
    is(name + ' was re-emitted in 076', d.from, '076_warehouse_note_numbers.sql');

  is('wh_inbound passes its date', /nid := wh_next\(k, d\);/.test(code(inb.body)), true);
  is('wh_outbound passes its date and its destination',
     /nid := wh_next\('OBN', d, dst\);/.test(code(out.body)), true);
  is('wh_return passes its date', /nid := wh_next\('RTN', d\);/.test(code(ret.body)), true);

  /* AND EACH CHECKS WHAT IT GOT BACK. The month in the number and the
     month in note_date have to be the same month; if they are not, a
     note is filed under one and numbered under another and nothing
     downstream would notice which was wrong.

     This line is also what makes these three definitions visible to
     migrations-live. Everything else in them is carried over from 068
     and 069 verbatim, and the call that changed is too short to be a
     marker - so without it a database still running 069 would have been
     reported as up to date, which is the one direction that guard
     exists to prevent. It was reported that way, and this is the fix. */
  for (const [name, d] of [['wh_inbound', inb], ['wh_outbound', out], ['wh_return', ret]]) {
    is(name + ' checks the number carries the note\'s month',
       /if nid not like '%-' \|\| to_char\(d,'YY-MM'\) \|\| '-%' then/.test(code(d.body)), true);
    is(name + ' and raises rather than filing it anyway',
       /raise exception 'Note number % does not carry the month of %\.', nid, d;/.test(code(d.body)), true);
  }

  /* and each still computes that date the way it always did, so the
     number and the note_date column cannot disagree */
  for (const [name, d] of [['wh_inbound', inb], ['wh_outbound', out], ['wh_return', ret]])
    is(name + " takes d from the payload, falling back to today",
       /d date := coalesce\(nullif\(p->>'date',''\)::date, current_date\)/.test(code(d.body)), true);

  /* THE OLD FILES STILL CONTAIN THE ONE-ARGUMENT CALL, and they should:
     a migration that has been run is a record of what happened, not a
     thing to go back and edit. 048 through 069 each re-emitted these
     functions calling wh_next(k), and when each of those files ran,
     wh_next(text) was the function that existed.

     So the rule is asserted where it bites - on LAST definitions, which
     are what the database actually holds. And the historical count is
     pinned beside it as a tripwire, so a NEW file adding a one-argument
     call is caught even though the twenty already there stand. That is
     the way this is most likely to break: somebody re-emits wh_inbound
     by copying the version in 069, and the copy calls a function that
     no longer exists. */
  const ONE_ARG = /wh_next\((k|'[A-Z]{3}')\)/g;
  const liveBodies = [...new Set([...code(ALL).matchAll(/create or replace function ([a-z0-9_]+)\(/g)]
    .map(m => m[1]))].map(n => ({ n, d: lastDef(n) }))
    .filter(x => x.d.body && ONE_ARG.test(code(x.d.body)) && (ONE_ARG.lastIndex = 0, true));
  is('no function\'s last definition calls the one-argument form',
     liveBodies.map(x => x.n + ' (' + x.d.from + ')'), []);

  const historical = files.filter(f => parseInt(f, 10) < 76)
    .reduce((n, f) => n + (code(sqlOf(f)).match(/wh_next\((k|'[A-Z]{3}')\)/g) || []).length, 0);
  is('and the one-argument calls left in older files are exactly the twenty already there',
     historical, 20);
  is('076 itself makes no one-argument call',
     /wh_next\((k|'[A-Z]{3}')\)/.test(code(sqlOf('076_warehouse_note_numbers.sql'))), false);

  /* re-emitting a function whole is the rule; a half-copy is the risk.
     These are the things each body must still contain. */
  is('wh_inbound still writes its note row',
     /insert into wh_notes\(id,kind,note_date,project,reservation_no,ref,site_id,site_name,removed_on,by_name,from_wh/
       .test(code(inb.body)), true);
  is('wh_outbound still refuses a site note with no site',
     /Type the site ID first/.test(out.body), true);
  is('wh_outbound still refuses a company note with no company',
     /Type the 3rd party company/.test(out.body), true);
  is('wh_outbound still delegates each item to wh_add_outbound_line',
     /perform wh_add_outbound_line\(nid, ln, p, it\)/.test(code(out.body)), true);
  is('wh_return still refuses to reverse something that is not an outbound note',
     /is a %, not an outbound note/.test(ret.body), true);
  is('and is still the long one, carried over whole',
     code(ret.body).split('\n').length > 70, true);
}

console.log('\n--- the page, on both shapes ---');
{
  const tkCls = new Function('return ' +
    (page.match(/const tkCls = id=>\{[\s\S]*?\};/) || [''])[0]
      .replace(/^const tkCls = /, '').replace(/;$/, ''))();
  is('an old outbound number is still the outbound colour', tkCls('OBN-26-0103'), 'dn');
  is('an old site return is still the return colour', tkCls('SRN-26-0007'), 'rt');
  is('an old inbound has no colour of its own', tkCls('GRN-26-0102'), '');
  is('a new site issue is the outbound colour', tkCls('TW-OBS-26-12-0001'), 'dn');
  is('a new 3rd party issue is too', tkCls('TW-OBT-26-12-0001'), 'dn');
  is('a new inbound return is the return colour', tkCls('TW-IBR-26-12-0001'), 'rt');
  is('a new inbound has no colour of its own', tkCls('TW-IBN-26-12-0001'), '');
  is('and nothing throws on no id at all', tkCls(''), '');
  is('nor on an undefined one', tkCls(undefined), '');
}

console.log('\n--- numbered in date order, not sheet order ---');
{
  /* the sequence inside a month is the order the notes are filed, so
     the groups are sorted before filing rather than left in the order
     the sheet happened to produce them */
  const impByDate = new Function('return ' +
    (page.match(/const impByDate=\(a,b\)=>\{[\s\S]*?\};/) || [''])[0]
      .replace(/^const impByDate=/, '').replace(/;$/, ''))();
  const order = gs => gs.slice().sort(impByDate).map(g => g.date || '(none)');
  is('two September notes come out oldest first',
     order([{ date: '2026-09-30' }, { date: '2026-09-04' }]),
     ['2026-09-04', '2026-09-30']);
  is('and so do months',
     order([{ date: '2026-12-01' }, { date: '2026-09-04' }, { date: '2026-10-22' }]),
     ['2026-09-04', '2026-10-22', '2026-12-01']);
  is('a group with no readable date goes last, since it is filed under today',
     order([{ date: '' }, { date: '2026-09-04' }, { date: '2026-12-01' }]),
     ['2026-09-04', '2026-12-01', '(none)']);
  is('several of those stay together at the end',
     order([{ date: '' }, { date: '2026-09-04' }, { date: '' }]),
     ['2026-09-04', '(none)', '(none)']);
  is('and it is stable on an already-ordered list',
     order([{ date: '2026-01-01' }, { date: '2026-01-01' }]),
     ['2026-01-01', '2026-01-01']);

  is('the inbound import files in that order', /IMP\.groups\.slice\(\)\.sort\(impByDate\)/.test(page), true);
  is('and so does the outbound one',
     /IMPO\.groups\.filter\(impOutHas\)\.sort\(impByDate\)/.test(page), true);
}

console.log('\n--- and the kind column was left alone ---');
{
  const m = code(sqlOf('076_warehouse_note_numbers.sql'));
  is('076 does not alter wh_notes', /alter table wh_notes/.test(m), false);
  is('nor rename a kind', /update wh_notes set kind/.test(m), false);
  is('nor rewrite a number that was already issued', /update wh_notes set id/.test(m), false);
  is('the page still builds a type from the kind, not the number',
     /K=\{GRN:'IN',SRN:'RT',OBN:'DN',RTN:'RN'\}/.test(page), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
