/* wh-rename-lookup.test.js - a value on a list can be corrected, and
   the notes that read it come with it.

     node tools/_lib/wh-rename-lookup.test.js

   WHY. 074 gave the lists a delete, and the delete refuses a value
   anything is still using. A misspelling is almost always already in
   use - that is how it gets noticed - so the one case the delete was
   built for is the one case it cannot help with. "Tooway Pahse 2" is
   not a different project; it is the right project spelled wrong.

   WHAT HAS TO HOLD. wh_lookups is only the list of suggestions. The
   value itself is a plain string copied onto each note and item when
   it was picked, so renaming the suggestion and leaving the copies
   produces exactly the state 074 exists to prevent: a name in the
   dropdown no record matches, and records reading a name that is not
   offered. Every holder column has to move in the same statement run.

   THE MAP IS THE WORK. There is no column naming its own lookup kind,
   so the list of places each kind is held is knowledge that lives in
   two files and nowhere else. This test pins 078's copy against 074's,
   which is the only independent copy there is.

   Synthetic throughout - ZZ sites, 10000002xx codes, TW- notes. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SQL = path.join(ROOT, 'supabase');
const page = fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'warehouse.js'), 'utf8');
const db = fs.readFileSync(path.join(ROOT, 'tools', '_lib', 'db.js'), 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* the last definition wins, the same rule the rest of the suite uses */
function lastDef(fn) {
  const re = new RegExp('create or replace function ' + fn +
    '\\([^)]*\\)[^$]*\\$\\$[\\s\\S]*?\\$\\$\\s*(?:language[^;]*)?;', 'i');
  let body = null, from = null;
  for (const f of fs.readdirSync(SQL).filter(f => f.endsWith('.sql')).sort()) {
    const m = fs.readFileSync(path.join(SQL, f), 'utf8').match(re);
    if (m) { body = m[0]; from = f; }
  }
  return { body, from };
}

console.log('--- 078 exists and is the one that answers ---');
const R = lastDef('wh_rename_lookup');
is('wh_rename_lookup is defined', !!R.body, true);
is('in 078', R.from, '078_warehouse_rename_lookup.sql');
is('owner only, like the delete beside it', /if not is_owner\(\) then raise/.test(R.body), true);
is('and the grant matches every other one',
   /revoke all on function wh_rename_lookup\(jsonb\) from public, anon;[\s\S]*?grant execute on function wh_rename_lookup\(jsonb\) to authenticated;/
     .test(fs.readFileSync(path.join(SQL, '078_warehouse_rename_lookup.sql'), 'utf8')), true);

console.log('\n--- it knows the same six lists the delete does ---');
{
  const D = lastDef('wh_delete_lookup');
  const kinds = b => [...new Set([...b.matchAll(/k = '(\w+)'/g)].map(m => m[1]))].sort();
  is('074 handles six kinds', kinds(D.body),
     ['location', 'party', 'project', 'purpose', 'source', 'vendor']);
  is('and 078 handles exactly the same six', kinds(R.body), kinds(D.body));
  is('078 refuses anything else',
     /k not in \('project','party','source','vendor','location','purpose'\)/.test(R.body), true);

  /* the columns, which is the part that would silently half-work */
  const cols = b => [...b.matchAll(/(wh_notes|wh_items)\s*(?:set\s+)?(\w+)\s*=\s*w\b|lower\((\w+)\) = lower\(v\)/g)];
  const touched = [...R.body.matchAll(/update (wh_notes|wh_items) set (\w+) = w where lower\(\2\) = lower\(v\)/g)]
    .map(m => m[1] + '.' + m[2]);
  is('078 moves every column 074 looks in', touched,
     ['wh_notes.project', 'wh_items.project', 'wh_notes.party',
      'wh_notes.from_wh', 'wh_items.from_wh', 'wh_items.vendor',
      'wh_items.bin', 'wh_notes.purpose']);
  is('which is eight columns across the six lists', touched.length, 8);

  /* 074 reads those same places to decide a refusal - if it grows a
     column and 078 does not, a rename would leave records behind */
  const held = [...D.body.matchAll(/from (wh_notes|wh_items) where lower\((\w+)\) = lower\(v\)/g)]
    .map(m => m[1] + '.' + m[2]);
  is('and 074 looks in exactly those places too',
     [...new Set(held)].sort(), [...new Set(touched)].sort());
}

console.log('\n--- matched loosely, written exactly ---');
is('every move matches case-insensitively',
   (R.body.match(/where lower\(\w+\) = lower\(v\)/g) || []).length, 8);
is('and writes the new spelling as given, not lowered',
   /set \w+ = w where/.test(R.body) && !/set \w+ = lower\(w\)/.test(R.body), true);
is('the capitals-only case is not treated as a duplicate',
   /if lower\(v\) <> lower\(w\)[\s\S]{0,120}?merged := true;/.test(R.body), true);
is('renaming a value to itself changes nothing',
   /if v = w then[\s\S]{0,200}?'changed',false\)/.test(R.body), true);

console.log('\n--- a merge is allowed, counted and checked ---');
is('merging deletes the row rather than orphaning it',
   /if merged then\s*\n\s*delete from wh_lookups where kind = k and name = v;/.test(R.body), true);
is('and the other branch renames it',
   /else\s*\n\s*update wh_lookups set name = w where kind = k and name = v;/.test(R.body), true);
is('the records moved are counted, not estimated',
   (R.body.match(/get diagnostics n = row_count; moved := moved \+ n;/g) || []).length, 8);
is('and the count comes back to the page', /'moved',moved/.test(R.body), true);
is('so does whether it was a merge', /'merged',merged/.test(R.body), true);

/* the function checks its own result rather than trusting the branch */
is('exactly one row carries the new name afterwards',
   /count\(\*\) from wh_lookups where kind = k and lower\(name\) = lower\(w\)\) <> 1/.test(R.body), true);
is('and the old name is gone from the list',
   /if exists \(select 1 from wh_lookups where kind = k and name = v\) then\s*\n\s*raise exception/.test(R.body), true);

console.log('\n--- the page sends it and says what happened ---');
is('db.js has a payload wrapper',
   /const whRenameLookup = p => whRpc\('wh_rename_lookup', \{ p \}\);/.test(db), true);
is('and it is exported', /whDeleteLookup, whRenameLookup,/.test(db), true);
is('the page declares the three keys it may send',
   /const WH_SENDS_wh_rename_lookup=\{kind:1,from:1,to:1\};/.test(page), true);
is('and sends nothing else',
   /whOnly\(WH_SENDS_wh_rename_lookup,\{kind,from:v,to:w\},'wh_rename_lookup'\)/.test(page), true);

{
  const fn = (page.match(/function setEdit\(kind,v,btn\)\{[\s\S]*?\n\}/) || [''])[0];
  is('setEdit exists', !!fn, true);
  is('a merge is confirmed before it happens', /confirm\(/.test(fn), true);
  is('and the confirmation names both sides and the count',
     /is already on the '\+label\+' list[\s\S]{0,400}?moves '\+n\+' record/.test(fn), true);
  is('only the capitals changing is not a merge, so it is not asked about',
     /x\.toLowerCase\(\)===w\.toLowerCase\(\)/.test(fn) && /x!==v/.test(fn), true);
  is('renaming to the same thing does nothing', /if\(w===v\)\{ close\(\); return; \}/.test(fn), true);
  is('an empty name is refused', /if\(!w\)\{[\s\S]{0,80}?Give it a name/.test(fn), true);
  is('the toast reports how many records moved, not just "renamed"',
     /record'\+\(\(\(r&&r\.moved\)\|\|0\)===1\?'':'s'\)\+' moved'/.test(fn), true);
  is('and the page reloads, because notes changed underneath it',
     /await reload\(\);/.test(fn), true);
  is('a refusal from the database is shown where he is looking',
     /\$\('#setMsg'\); if\(m\) m\.textContent=e\.message/.test(fn), true);
}

is('every row in Settings offers Edit beside Remove',
   /setEdit\('\$\{k\}',this\.dataset\.v,this\)[\s\S]{0,200}?setRemove\('\$\{k\}',this\.dataset\.v,this\)/.test(page), true);
is('and both stay owner-only',
   /\$\{OWNER\(\)\?`<button class="btn sm" onclick="setEdit/.test(page), true);

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
