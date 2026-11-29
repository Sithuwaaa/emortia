/* wh-part-issue.test.js - one row is not one thing.

     node tools/_lib/wh-part-issue.test.js

   Thirty jumpers arrive as one row, because they came on one line of
   one GIN, and twenty-four go to a site. That could not be done: the
   non-drum branch of wh_add_outbound_line set status='out' and wrote
   the line at the item's whole quantity. Only a drum could be
   part-issued, because only a drum had somewhere to record "some of
   it" - its readings.

   THE SAME ASSUMPTION FAILS TWICE and this file watches both ends of
   it. A 30-count box and a 9,000 m delivery are each one row standing
   for many physical things. Taking part of a count and breaking a
   cable line into drums are the same arithmetic read in two
   directions, so 071 gave them one vocabulary - wh_assert_part and
   wh_assert_splits - rather than two refusals that say almost the
   same thing in almost the same words. That is how the lookup boxes
   and the outbound guards each ended up with two answers to one
   question, and it is the thing to keep from happening again. */

const fs = require('fs');
const path = require('path');

const SQLDIR = path.join(__dirname, '..', '..', 'supabase');
const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const page = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

function lastDef(fn) {
  const files = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  let body = null, from = null;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(SQLDIR, f), 'utf8').replace(/\r/g, '');
    const m = sql.match(new RegExp('create or replace function ' + fn + '\\([^)]*\\)[\\s\\S]*?\\$\\$;', 'i'));
    if (m) { body = m[0]; from = f; }
  }
  return { body, from };
}
const code = sql => (sql || '').replace(/\/\*[\s\S]*?\*\//g, ' ')
  .split('\n').map(l => l.replace(/--.*$/, '')).join('\n');

const ao = lastDef('wh_add_outbound_line');
const A = code(ao.body);
console.log('--- part of a count ---');
console.log('  the outbound item body lives in ' + ao.from + '\n');

is('the branch exists', /nullif\(it->>'part',''\)::numeric is not null/.test(A), true);
is('and only when the part is smaller than what is there',
   /nullif\(it->>'part',''\)::numeric < L\.qty/.test(A), true);
is('a serialised row is not taken by it', /coalesce\(L\.sn,''\) = ''/.test(A), true);
is('nor is a drum - it has its own branch', /L\.drum_name is null/.test(A), true);
is('it still refuses a row that is not in stock',
   (A.match(/is not in stock \(it went out on/g) || []).length >= 2, true);

console.log('\n--- what it does to the stock ---');
is('the count comes off the row', /update wh_items set qty = qty - q/.test(A), true);
is('a new row carries what went out', /insert into wh_items\(code,name,cat,uom,qty,sn,bin,project,status,source/.test(A), true);
is('it is marked out, on this note', /nid, d,\n\s*case when dst='site' then sid end/.test(A), true);
is('and the line is written for the part, not the whole',
   /insert into wh_lines\(note_id,item_id,line_no,qty,remarks\)\n\s*values \(nid, iid, ln, q,/.test(A), true);
is('the serial is not copied onto the piece that went',
   /select L\.code, L\.name, L\.cat, L\.uom, q, null, L\.bin/.test(A), true);

console.log('\n--- one vocabulary for taking part of something ---');
{
  const ap = code(lastDef('wh_assert_part').body), as = code(lastDef('wh_assert_splits').body);
  is('wh_assert_part exists', ap.length > 50, true);
  is('wh_assert_splits exists', as.length > 50, true);
  is('the count guard is used rather than restated',
     /perform wh_assert_part\(L\.qty, q,/.test(A), true);
  is('it refuses zero and below', /Give a number above zero/.test(ap), true);
  is('and says what is actually there', /There are only % % of % in stock/.test(ap), true);
  is('it never clamps silently', /least|greatest|min\(|max\(/i.test(ap), false);
  is('the split guard names the difference', /a difference of % %/.test(as), true);
  is('and counts the units it was given', /% unit% come to/.test(as), true);
  /* the point of having two helpers is that nothing writes a third */
  const all = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .map(f => fs.readFileSync(path.join(SQLDIR, f), 'utf8')).join('\n');
  is('nothing else writes its own "only N in stock" refusal',
     (all.match(/There are only % % of % in stock/g) || []).length, 1);
}

console.log('\n--- and the page says the same thing, first ---');
is('it knows which rows can be split',
   /const partable=L=>!!L&&!L\.drum&&!String\(L\.sn\|\|''\)\.trim\(\)&&\+L\.qty>1/.test(page), true);
is('it sends part only when it is a part',
   /part:\(partable\(L\)&&\+r\.qty>0&&\+r\.qty<L\.qty\)\?\+r\.qty:null/.test(page), true);
is('it refuses more than is in stock in the same words',
   /There are only \$\{fmt\(L\.qty\)\} \$\{L\.uom\|\|'EA'\}/.test(page), true);
is('and refuses zero in the same words too',
   /is going\? Give a number above zero/.test(page), true);

/* ---- prove it by breaking ---- */
console.log('\n  --- the branch as it was ---');
{
  const files = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).filter(f => parseInt(f, 10) < 71);
  let before = null;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(SQLDIR, f), 'utf8').replace(/\r/g, '');
    const m = sql.match(/create or replace function wh_add_outbound_line\([^)]*\)[\s\S]*?\$\$;/i);
    if (m) before = code(m[0]);
  }
  is('there was no part branch at all', /it->>'part'/.test(before), false);
  is('and the non-drum path sent the whole row',
     /update wh_items set status='out', out_note=nid/.test(before), true);
  is('which is still there, for when the part IS the whole',
     /update wh_items set status='out', out_note=nid/.test(A), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
