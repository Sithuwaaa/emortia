/* wh-note-numbers.test.js - a note number says which kind and which month.

     node tools/_lib/wh-note-numbers.test.js

   WHAT 076 AND 077 CHANGED. A note was GRN-26-0001: one counter per
   kind, restarting with the year, and the same four-digit padding since
   051. It is now TW-IBN-26-12-0001 - the kind, the month, and a running
   count.

   THE COUNT DOES NOT RESTART EACH MONTH, and this file said it did.
   076 keyed a counter per kind AND per month to make 0001 come round
   again every month; 077 reversed that to one counter per kind for all
   time, keeping YY-MM as a statement of when the movement happened
   rather than as the thing that decides where the count starts. The
   per-month assertions below were written for 076 and were wrong from
   the moment 077 landed - see the extractor note for why they went on
   passing anyway.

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
const HTML = fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'index.html'), 'utf8');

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

/* the last definition wins, so that is the one every assertion reads.

   THE TERMINATOR HAS TO ALLOW BOTH FOOTERS, and this is the whole
   reason the file needed revisiting. 164 of the 165 function bodies
   under supabase/ put the language clause before the body and end
   "$$;". 077 puts it after: "end $$ language plpgsql security definer
   set search_path = public;". A pattern ending on "$$;" does not match
   077 AT ALL, and the loop below keeps whatever it last matched - so it
   fell back to 076, announced "wh_next, as it last stands (076...)" and
   passed 77 assertions about a design 077 had already reversed. A guard
   that cannot see the file it is guarding reports green.

   So the body is bounded explicitly: header, the OPENING $$ (reached
   with [^$]* so the lazy jump cannot stop on it), the body, the closing
   $$, then either footer. */
const DEF = fn => new RegExp(
  'create or replace function ' + fn + '\\([^)]*\\)' +   /* ...(args) */
  '[^$]*\\$\\$' +                                       /* returns x as $$ */
  '[\\s\\S]*?\\$\\$\\s*(?:language[^;]*)?;', 'i');       /* body, then $$; or $$ language ...; */
function lastDef(fn) {
  let body = null, from = null;
  for (const f of files) { const m = sqlOf(f).match(DEF(fn)); if (m) { body = m[0]; from = f; } }
  return { body, from };
}
/* AND THE SKIP MUST NOT BE SILENT. Which file last defines a function
   is also answerable without the body pattern at all - the newest file
   whose text contains the header. When the two disagree the body
   pattern missed something, and that is a failure naming both files
   rather than a green run on a stale definition. */
const lastMention = fn => files.filter(f =>
  new RegExp('create or replace function ' + fn + '\\(', 'i').test(sqlOf(f))).pop() || null;
/* comments are prose about what used to be, so they must not be read as
   code that still is */
const code = s => (s || '').replace(/\/\*[\s\S]*?\*\//g, ' ')
  .split('\n').map(l => l.replace(/--.*$/, '')).join('\n');

const nx = lastDef('wh_next');
const N = code(nx.body);

console.log('--- the extractor reached the newest definition of each ---');
for (const fn of ['wh_next', 'wh_inbound', 'wh_outbound', 'wh_return'])
  is(fn + ': read from the newest file that defines it', lastDef(fn).from, lastMention(fn));

console.log('\n--- wh_next, as it last stands (' + nx.from + ') ---');
is('it is in 077', nx.from, '077_warehouse_note_numbers_run_on.sql');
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

console.log('\n--- ONE counter per kind, running on; the month is the note\'s own ---');
is('the counter is keyed on the prefix alone',
   /insert into wh_counters\(kind,n\) values \(pfx, 0\) on conflict \(kind\) do nothing/.test(N), true);
is('and then taken under the row lock, not raced for',
   /update wh_counters set n = n \+ 1 where kind = pfx returning n into v/.test(N), true);
is('no month is built into the key any more', /key :=|YYMM/.test(N), false);
is('the number is still TW, the prefix, the year, the month and four digits',
   /return 'TW-' \|\| pfx \|\| '-' \|\| to_char\(coalesce\(d, current_date\),'YY-MM'\)\s*\|\| '-' \|\| lpad\(v::text, 4, '0'\)/
     .test(N), true);
is('so the month still comes from the note, never from today',
   /to_char\(current_date/.test(N), false);
is('and it refuses rather than returning a number it did not get',
   /if v is null then raise exception 'could not take a number for %', pfx/.test(N), true);

/* WHAT RUNNING ON COSTS, written down because it is a consequence of
   the request and not a defect: a note filed late but dated early gets
   a HIGHER number than notes dated after it. Both importers sort by
   date before filing (asserted at the end of this file), so numbers and
   dates ascend together for anything loaded as a batch. A single
   backdated note typed in by hand is the case where they do not. */
is('numbers do not restart, so they are unique across months regardless',
   /insert into wh_counters\(kind,n\) values \(key/.test(N), false);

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

console.log('\n--- 077 folds 076\'s month rows forward rather than dropping them ---');
{
  /* a site that had already run 076 holds IBN-2609, IBN-2610 and so on,
     and those numbers are on real notes. Seeding IBN at 0 and leaving it
     there would reissue every one of them. */
  const m = code(sqlOf('077_warehouse_note_numbers_run_on.sql'));
  is('the four running counters are seeded, without disturbing an existing one',
     /insert into wh_counters\(kind, n\) values \('IBN',0\),\('IBR',0\),\('OBS',0\),\('OBT',0\)\s*on conflict \(kind\) do nothing;/.test(m), true);
  is('each then takes the sum of its own month rows',
     /set n = greatest\(c\.n, \(\s*select coalesce\(sum\(m\.n\),0\) from wh_counters m\s*where m\.kind ~ \('\^' \|\| c\.kind \|\| '-\[0-9\]\{4\}\$'\)\)\)/.test(m), true);
  is('and greatest() means it can only ever go up',
     /greatest\(c\.n,/.test(m), true);
  is('only the four are folded', /where c\.kind in \('IBN','IBR','OBS','OBT'\)/.test(m), true);
  is('the month-keyed rows go only after that, and only those',
     /delete from wh_counters where kind ~ '\^\(IBN\|IBR\|OBS\|OBT\)-\[0-9\]\{4\}\$';/.test(m), true);
  is('077 leaves DMY alone', /DMY/.test(m), false);
  is('and rewrites no number that was already issued', /update wh_notes/.test(m), false);
  is('it is re-runnable: every write is an upsert, a greatest or a keyed delete',
     /insert into wh_counters[\s\S]*on conflict \(kind\) do nothing/.test(m), true);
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

console.log('\n--- the row the id, the chip and the date have to share ---');
{
  /* "19 Nov" was coming out 21px wide and wrapping inside its own
     badge. Nothing on the row was pinned, so when the ids grew to
     TW-IBN-26-11-0057 and the row gained a kind chip, the date was
     the part that gave way. Measured on the page at the real column
     width: the row wanted 312px of a 293px line. */

  const css = HTML.slice(HTML.indexOf('<style'), HTML.indexOf('</style>'));

  is('the column is wide enough for what is now on the row',
     /grid-template-columns:410px 1fr/.test(css), true);
  is('the date keeps its width', /\.tic \.a \.d\{[^}]*flex:none/.test(css), true);
  is('and does not wrap inside it', /\.tic \.a \.d\{[^}]*white-space:nowrap/.test(css), true);
  is('the id keeps its width too', /\.tic \.a \.tk\{flex:none/.test(css), true);

  /* the chip is the one that gives way, and it does it readably */
  is('the chip may shrink', /\.tic \.a \.st\{flex:0 1 auto/.test(css), true);
  is('down past its own content', /\.tic \.a \.st\{[^}]*min-width:0/.test(css), true);
  is('with an ellipsis rather than a hard cut',
     /\.tic \.a \.st\{[^}]*text-overflow:ellipsis/.test(css), true);
  is('and the row itself can let it', /\.tic \.a\{[^}]*min-width:0/.test(css), true);

  /* the labels were cut to fit at the same time - the one that was
     measured is the longest, so nothing may go past it */
  const LONGEST = 'OBT \\u00b7 3RD PARTY';
  const chip = (page.match(/const kindChip=t=>[\s\S]*?\]\);/) || [''])[0];
  const labels = [...chip.matchAll(/\['(?:wh|rt|dn|tp)','([^']+)'\]/g)].map(m => m[1]);
  is('the four chip labels are the ones that were measured', labels,
     ['OBT \\u00b7 3RD PARTY', 'OBS \\u00b7 SITE', 'IBR \\u00b7 RETURN', 'IBN \\u00b7 NEW']);
  is('and none is longer than the one the width was checked against',
     labels.every(t => t.length <= LONGEST.length), true);
}

console.log('\n--- and the outbound list can be narrowed the way the inbound one can ---');
{
  /* inbound has had All / New stock / Site returns since it was
     built; outbound had nothing. dest already holds 'site' or
     'party' on every outbound note, so the filter reads the column
     and nothing new is stored. */
  const bar = (HTML.match(/<div class="seg" id="if">[\s\S]*?<\/div>/) || [''])[0];
  is('the bar exists', !!bar, true);
  is('and offers the three, in the order inbound offers its three',
     [...bar.matchAll(/data-f="([^"]*)"[^>]*>([^<]*)</g)].map(m => m[1] + ':' + m[2]),
     [':All', 'site:To site', 'party:To 3rd party']);
  is('All is the one that starts on', /data-f="" class="on"/.test(bar), true);
  is('and it is wired the same way rf is',
     /seg\('#if','f',v=>\{iFilter=v;renderIList\(\)\}\);/.test(page), true);

  /* the filter itself, run over notes rather than read */
  const keep = new Function('iFilter', 'list',
    "return list.filter(t=>t.type==='DN'&&(!iFilter||(t.dest||'site')===iFilter)).map(t=>t.id);");
  const notes = [
    { id: 'TW-OBS-26-12-0003', type: 'DN', dest: 'site' },
    { id: 'TW-OBT-26-12-0002', type: 'DN', dest: 'party' },
    { id: 'TW-OBS-26-12-0002', type: 'DN', dest: '' },
    { id: 'TW-IBN-26-12-0001', type: 'IN', dest: '' }
  ];
  is('All shows every outbound note and no inbound one',
     keep('', notes), ['TW-OBS-26-12-0003', 'TW-OBT-26-12-0002', 'TW-OBS-26-12-0002']);
  is('To site shows the site ones',
     keep('site', notes), ['TW-OBS-26-12-0003', 'TW-OBS-26-12-0002']);
  is('To 3rd party shows the company one', keep('party', notes), ['TW-OBT-26-12-0002']);
  is('a note with no dest counts as a site one, as it does everywhere else',
     keep('site', notes).includes('TW-OBS-26-12-0002'), true);
  is('and it is not also counted as a company one',
     keep('party', notes).includes('TW-OBS-26-12-0002'), false);

  is('the list really applies it', /iFilter\|\|\(t\.dest\|\|'site'\)===iFilter/.test(page), true);
}

console.log('\n--- the chip says what the id says ---');
{
  /* the ids have read TW-IBN and TW-IBR since 076 while the chip
     beside them still read GRN - NEW STOCK and SRN - SITE RETURN, so
     one note was labelled two ways on one line. TW is Tooway, IBN
     InBoundNew, IBR InBoundReturn, OBS OutBoundSite, OBT
     OutBoundThird. */
  const kindChip = new Function('return ' +
    (page.match(/const kindChip=t=>t\.type==='DN'[\s\S]*?\]\);/) || [''])[0]
      .replace(/^const kindChip=/, '').replace(/;$/, ''))();

  is('new stock is IBN', kindChip({ type: 'IN' }), ['wh', 'IBN \u00b7 NEW']);
  is('a site return is IBR', kindChip({ type: 'RT' }), ['rt', 'IBR \u00b7 RETURN']);
  is('an outbound to a site is OBS',
     kindChip({ type: 'DN', dest: 'site' }), ['dn', 'OBS \u00b7 SITE']);
  is('and to a company OBT',
     kindChip({ type: 'DN', dest: 'party' }), ['tp', 'OBT \u00b7 3RD PARTY']);
  is('an outbound with no dest reads as a site one, which is the default everywhere',
     kindChip({ type: 'DN' })[1], 'OBS \u00b7 SITE');

  is('no chip still says GRN', /GRN \u00b7 NEW STOCK/.test(page), false);
  is('nor SRN', /SRN \u00b7 SITE RETURN/.test(page), false);

  /* the column is not the label, and it did not move */
  is('the page still builds a type from the kind, not the chip',
     /K=\{GRN:'IN',SRN:'RT',OBN:'DN',RTN:'RN'\}/.test(page), true);
  is('and still sends GRN or SRN when it files an inbound note',
     /kind:nIn\.type==='RT'\?'SRN':'GRN'/.test(page), true);

  /* both lists use it, and the outbound one did not have a chip before */
  is('the inbound list shows the chip', /#rList[\s\S]{0,400}?kindChip\(t\)/.test(page), true);
  is('and so does the outbound list', /#iList[\s\S]{0,400}?kindChip\(t\)/.test(page), true);
}

console.log('\n--- and the lists read down in number order ---');
{
  /* both lists sorted on the date and both read 0002, 0003, 0001.
     Several notes share a date, and a backdated note takes a HIGHER
     number than notes dated after it - which is 077’s own
     consequence - so date order and number order are different
     orders and he wants the number. */
  /* noKey is a const the comparator closes over, so it is declared
     inside the sandbox rather than returned - "return const …" is
     not a thing, and that is what the first attempt wrote. */
  const byNo = new Function(
    (page.match(/const noKey=id=>\{[\s\S]*?\n(?=const byNo)/) || [''])[0] +
    (page.match(/const byNo=\(a,b\)=>[^\n]*/) || [''])[0] + '\nreturn byNo;')();
  const order = ids => ids.map(id => ({ id })).sort(byNo).map(x => x.id);

  is('the inbound numbers he saw come out in sequence',
     order(['TW-IBN-26-12-0002', 'TW-IBN-26-12-0003', 'TW-IBN-26-12-0001']),
     ['TW-IBN-26-12-0003', 'TW-IBN-26-12-0002', 'TW-IBN-26-12-0001']);
  is('and the outbound ones',
     order(['TW-OBS-26-12-0010', 'TW-OBS-26-12-0008', 'TW-OBS-26-12-0009', 'TW-OBS-26-12-0007']),
     ['TW-OBS-26-12-0010', 'TW-OBS-26-12-0009', 'TW-OBS-26-12-0008', 'TW-OBS-26-12-0007']);

  /* two counters cannot interleave into one sequence, so the list
     groups by kind and reads down within each */
  is('IBN and IBR stay in their own runs',
     order(['TW-IBN-26-12-0002', 'TW-IBR-26-12-0008', 'TW-IBN-26-12-0057', 'TW-IBR-26-12-0010']),
     ['TW-IBR-26-12-0010', 'TW-IBR-26-12-0008', 'TW-IBN-26-12-0057', 'TW-IBN-26-12-0002']);

  is('a number past 9999 still sorts above a smaller one',
     order(['TW-IBN-26-12-0999', 'TW-IBN-26-12-10000']),
     ['TW-IBN-26-12-10000', 'TW-IBN-26-12-0999']);
  is('an unpadded number lands where its value says, not its text',
     order(['TW-IBN-26-12-9', 'TW-IBN-26-12-11']),
     ['TW-IBN-26-12-11', 'TW-IBN-26-12-9']);

  is('notes under the old scheme sort below the TW ones, which is still newest first',
     order(['GRN-26-0102', 'TW-IBN-26-12-0001', 'SRN-26-0007']),
     ['TW-IBN-26-12-0001', 'SRN-26-0007', 'GRN-26-0102']);
  is('an id with no number at all does not throw',
     order(['TW-IBN-26-12-0001', 'draft']).length, 2);

  /* and both lists really do use it */
  is('the inbound list sorts by number', /#rList[\s\S]{0,200}?\.sort\(byNo\)/.test(page), true);
  is('and so does the outbound one', /#iList[\s\S]{0,200}?\.sort\(byNo\)/.test(page), true);
  is('neither still sorts on the date',
     /sort\(\(a,b\)=>b\.date\.localeCompare\(a\.date\)\)/.test(page), false);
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
