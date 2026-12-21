/* materials-wipe.test.js - the question and the delete must mean one thing.

     node tools/_lib/materials-wipe.test.js

   THE SAME SHAPE AS dataset-wipe.test.js, in the last place that still had
   it. materialsWipe deleted with .not('code','is',null) while
   materialsCount - the number the confirm box puts in front of Sithara -
   counted the whole table with no filter at all. Two spellings of "every
   row", one in the question and a different one in the act.

   IT IS LATENT HERE, NOT LIVE, AND THAT IS WORTH BEING EXACT ABOUT.
   materials.code is the primary key and NOT NULL - 1,846 rows today, 0 of
   them null - so the two spellings cannot pick out different rows and no
   wipe has ever left anything behind. The reason to close it anyway is
   that nothing in db.js said that, and the identical pair in datasetWipe
   was not latent: `sites` allowed a null keycol, and the heading said
   empty over the top of surviving rows.

   So these assertions are about the two calls agreeing BY CONSTRUCTION.
   The null-code rows below cannot exist in the real table - they exist in
   the fake precisely to show that the count and the delete no longer part
   company if one ever could.

   Nothing here is a real material. The codes are invented and sit in the
   range this repository reserves for them - the one identifiers.test.js
   names when it refuses a new one.
*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const Fake = require(path.join(ROOT, 'tools', '_lib', 'fake-supabase.js'));
const { lift } = require(path.join(ROOT, 'tools', '_lib', 'reachable.js'));

let pass = 0, fail = 0;
const is = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fail++; console.log('FAIL ' + label + '\n  got  ' + a + '\n  want ' + b);
};

const DB_SRC = fs.readFileSync(path.join(ROOT, 'tools', '_lib', 'db.js'), 'utf8')
  .split('\r\n').join('\n');

/* lift() brace-matches from the word `function` and so drops the `async`
   in front of it. A sync copy of an async function is not the function
   under test, so it goes back on. */
const reAsync = src => (src && !/^\s*async/.test(src)) ? 'async ' + src : src;
const countSrc = reAsync(lift(DB_SRC, 'materialsCount'));
const wipeSrc  = reAsync(lift(DB_SRC, 'materialsWipe'));
is('materialsCount came out of db.js', !!countSrc, true);
is('materialsWipe came out of db.js', !!wipeSrc, true);

/* everyRow is a const arrow, so lift() cannot brace-match it - taken by
   its own line, and asserted, so a rename says so instead of silently
   running an older copy. */
const everyRowSrc = (DB_SRC.match(/^\s*const everyRow = .*$/m) || [''])[0];
is('and everyRow with them', /is\.null/.test(everyRowSrc), true);

const CODES = ['1000000101', '1000000102', '1000000103', '1000000104'];
const seed = () => ({
  materials: [
    { code: CODES[0], descr: 'Invented part A', type: 'ZZ', vendor: 'ZZ', attrs: {} },
    { code: CODES[1], descr: 'Invented part B', type: 'ZZ', vendor: 'ZZ', attrs: {} },
    /* Two rows the real table forbids. They are the whole point: under the
       old pair the count saw them and the delete did not. */
    { code: null, descr: 'Impossible row one', type: 'ZZ', vendor: 'ZZ', attrs: {} },
    { code: null, descr: 'Impossible row two', type: 'ZZ', vendor: 'ZZ', attrs: {} }
  ]
});

function build(rows) {
  const db = Fake.client(rows ? { materials: rows } : seed());
  const fns = new Function('client', 'everyRowSrc', `
    ${everyRowSrc}
    ${countSrc}
    ${wipeSrc}
    return { materialsCount, materialsWipe };
  `)(async () => db);
  return { db, fns };
}

(async () => {

console.log('--- the question and the delete cover the same rows ---');
{
  /* THE ASSERTION THAT FAILS AGAINST THE OLD CODE. Not a claim about how
     many rows there are - a claim that the two calls ask the same thing.
     Before the fix the count carried no filter at all, so this is empty
     on one side and a predicate on the other. */
  const { db, fns } = build();
  await fns.materialsCount();
  await fns.materialsWipe();
  const calls = db.__calls.filter(c => c.table === 'materials');
  const countCall = calls.find(c => c.op === 'select');
  const wipeCall  = calls.find(c => c.op === 'delete');

  const predicate = c => JSON.stringify((c.filters || []).map(f => f.or || [f.col, f.op, f.val]));
  is('the count carries a predicate at all', (countCall.filters || []).length > 0, true);
  is('and it is the one the delete uses', predicate(countCall), predicate(wipeCall));
  is('which is everyRow, not a hand-spelled one',
     (countCall.filters || []).some(f => /code\.is\.null/.test(f.or || '')), true);
}

console.log('\n--- and they agree on the number ---');
{
  const { fns } = build();
  const before = await fns.materialsCount();
  is('the count sees every row', before.n, 4);
  is('with no error', before.error, null);

  const removed = await fns.materialsWipe();
  is('the delete removes every row it counted', removed, 4);

  const after = await fns.materialsCount();
  is('and the list is empty afterwards', after.n, 0);
}

console.log('\n--- a list with nothing impossible in it behaves the same ---');
{
  /* The real shape of the table: every code present. */
  const { fns } = build(CODES.map(code =>
    ({ code, descr: 'Invented ' + code, type: 'ZZ', vendor: 'ZZ', attrs: {} })));
  is('four rows', (await fns.materialsCount()).n, 4);
  is('four removed', await fns.materialsWipe(), 4);
  is('none left', (await fns.materialsCount()).n, 0);
}

console.log('\n--- an empty list is not an error ---');
{
  const { fns } = build([]);
  is('nothing to count', (await fns.materialsCount()).n, 0);
  is('and nothing removed', await fns.materialsWipe(), 0);
}

console.log('\n--- a refusal reads as a refusal ---');
{
  /* RLS on materials is "for all using (is_owner())". A signed-in reader
     who is not the owner gets no error from the DELETE - the rows are
     simply not visible to it - so the honest thing is the 0 the server
     reports, which the page then shows. */
  const { db, fns } = build();
  db.__fail({ times: 1, message: 'new row violates row-level security policy' });
  let msg = '';
  try { await fns.materialsWipe(); } catch (e) { msg = e.message; }
  is('the message names who can do it', msg, 'Only Sithara can empty the material list.');
}
{
  /* The count hands a refusal back rather than throwing, because the page
     shows it in the confirm box and a thrown error there would read as the
     list being empty. */
  const { db, fns } = build();
  db.__fail({ times: 1, message: 'permission denied for table materials' });
  let threw = '';
  let got = null;
  try { got = await fns.materialsCount(); } catch (e) { threw = e.message; }
  is('the count does not throw on a refused read', threw, '');
  is('it reports no number', got.n, null);
  is('and says the sign-in is the problem', got.error,
     'Your sign-in has run out. Reload the page and sign in again.');
}

console.log('\n--- the count still refuses to guess when it cannot read ---');
{
  const { db, fns } = build();
  db.__fail({ times: 1, message: 'JWT expired' });
  const got = await fns.materialsCount();
  is('no number is invented', got.n, null);
  is('and the reason is the one a person can act on', got.error,
     'Your sign-in has run out. Reload the page and sign in again.');
}
{
  const { db, fns } = build();
  db.__fail({ times: 1, message: 'relation "public.materials" does not exist' });
  const got = await fns.materialsCount();
  is('a missing table names the migration', got.error,
     'The material list is not switched on yet - run migration 017.');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);

})();
