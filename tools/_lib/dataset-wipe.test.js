/* dataset-wipe.test.js - emptying a list must not report work it did not do.

     node tools/_lib/dataset-wipe.test.js

   WHAT WENT WRONG. datasetWipe deleted with .not(keycol,'is',null) while
   datasetCount - the number the confirm box shows - counted the whole
   table. The two covered different rows. Then row_count was written as a
   flat 0 regardless, so a row with a null keycol survived the delete and
   the heading said the list was empty over the top of it. A tool claiming
   success for work it did not do is the failure shape being removed
   everywhere else in this repository, so it is worth a file of its own.

   It was not a live bug: `sites` holds 0 null-keycol rows out of 5,947
   today, and nothing here was ever run against that table. Every row
   below is invented and lives only inside the fake. Site codes are in the
   reserved ZZ#### range.

   WHY THE FUNCTIONS ARE LIFTED RATHER THAN COPIED. db.js is a browser
   IIFE that pulls the client off a CDN, so it cannot be required here.
   Copying the two functions into the test would mean testing a copy that
   can drift from the original the moment somebody edits one and not the
   other - which is the same drift this suite exists to catch elsewhere.
   They are brace-matched out of the real file instead, the pattern
   dataset-gate.test.js uses.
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

/* lift() brace-matches from the word `function`, so it hands back the
   body with the `async` in front of it missing. Put back here rather
   than worked around: both of these are async in db.js, and a sync copy
   of an async function is not the function under test. */
const reAsync = src => (src && !/^\s*async/.test(src)) ? 'async ' + src : src;
const countSrc = reAsync(lift(DB_SRC, 'datasetCount'));
const wipeSrc = reAsync(lift(DB_SRC, 'datasetWipe'));
is('datasetCount came out of db.js', !!countSrc, true);
is('datasetWipe came out of db.js', !!wipeSrc, true);

/* everyRow is a const arrow, not a function declaration, so lift() cannot
   brace-match it. Taken by its own line, and asserted to exist - if it is
   renamed or removed this test says so rather than quietly running an
   older copy. */
const everyRowSrc = (DB_SRC.match(/^\s*const everyRow = .*$/m) || [''])[0];
is('and everyRow with them', /is\.null/.test(everyRowSrc), true);

/* The two tables the keys map to, and the column each is keyed by - read
   out of db.js rather than restated, for the same reason. */
const TABLE_SRC = (DB_SRC.match(/^\s*const TABLE\s*=.*$/m) || [''])[0];
const KEYCOL_SRC = (DB_SRC.match(/^\s*const KEYCOL\s*=.*$/m) || [''])[0];
is('the table map came too', /site_access/.test(TABLE_SRC), true);

/* ---- build the pair, with the fake underneath ------------------------ */
function build(seed, opts) {
  const db = Fake.client(seed, opts);
  const cacheWrites = [];
  const fns = new Function('client', 'session', 'noClient', 'cacheSet', `
    ${TABLE_SRC}
    ${KEYCOL_SRC}
    ${everyRowSrc}
    ${countSrc}
    ${wipeSrc}
    return { datasetCount, datasetWipe };
  `)(
    async () => db,
    async () => ({ user: { id: 'ZZ-owner' } }),
    () => new Error('not connected'),
    async (k, v) => { cacheWrites.push([k, v]); }
  );
  return { db, fns, cacheWrites };
}

/* Two rows with a site_id, two without. The null ones are the whole
   point: they are what the old predicate walked past. */
const seed = () => ({
  sites: [
    { site_id: 'ZZ0001', name: 'North yard' },
    { site_id: null,     name: 'a row that lost its code' },
    { site_id: 'ZZ0002', name: 'South yard' },
    { site_id: null,     name: 'and another' }
  ],
  datasets: [{ key: 'site_access', row_count: 4, updated_at: '2026-01-01T00:00:00Z' }]
});

(async () => {

console.log('--- the count and the delete cover the same rows ---');
{
  const { fns } = build(seed());
  const before = await fns.datasetCount('site_access');
  is('the confirm box counts every row, nulls included', before.n, 4);
}
{
  const { db, fns, cacheWrites } = build(seed());
  const removed = await fns.datasetWipe('site_access');
  is('the wipe removes every row, nulls included', removed, 4);

  const left = await db.from('sites').select('site_id');
  is('nothing survives it', left.data, []);

  const meta = await db.from('datasets').select('*').eq('key', 'site_access');
  is('row_count is what the delete left behind', meta.data[0].row_count, 0);
  is('and it records who did it', meta.data[0].updated_by, 'ZZ-owner');
  is('the local copy is emptied too', cacheWrites.length, 1);
}
{
  /* THE NUMBER THE USER IS SHOWN AND THE NUMBER THAT GOES MUST AGREE.
     This is the assertion the old code could not pass. */
  const { fns } = build(seed());
  const before = await fns.datasetCount('site_access');
  const removed = await fns.datasetWipe('site_access');
  is('what was counted is what was deleted', [before.n, removed], [4, 4]);
}

console.log('\n--- it refuses to say empty when it is not ---');
{
  /* A delete that only gets part way. partialAfter lets the fake fail the
     call after N, so the delete lands and the confirming read fails: the
     heading must not be written at all. */
  const { db, fns } = build(seed());
  db.__fail({ times: 1, message: 'row-level security policy violation' });
  let threw = '';
  try { await fns.datasetWipe('site_access'); } catch (e) { threw = e.message; }
  is('a refused delete says who may do it', /Only Sithara can empty this list/.test(threw), true);

  const meta = await db.from('datasets').select('*').eq('key', 'site_access');
  is('and row_count is left exactly as it was', meta.data[0].row_count, 4);
  const left = await db.from('sites').select('site_id');
  is('with the rows still there', left.data.length, 4);
}
{
  /* The read-back cannot be reached, so the wipe does not know whether it
     worked. It must not write a 0 on a guess. */
  const { db, fns } = build(seed());
  db.__partial({ after: 1 });            // delete lands, the read-back fails
  let threw = '';
  try { await fns.datasetWipe('site_access'); } catch (e) { threw = e.message; }
  db.__settle();   // stop the fake failing, so this test can read what happened
  is('an unconfirmable wipe throws instead of writing',
     /could not confirm the list is empty/.test(threw), true);

  const meta = await db.from('datasets').select('*').eq('key', 'site_access');
  is('and the heading still shows the old number', meta.data[0].row_count, 4);
}

console.log('\n--- the shape it replaces, on the same rows ---');
{
  /* Not a test of db.js - a demonstration, against the same fixture, of
     what the old predicate did. If this ever stops leaving rows behind,
     the fake has changed and the test above is no longer proving
     anything. */
  const { db } = build(seed());
  const r = await db.from('sites').delete({ count: 'exact' }).not('site_id', 'is', null);
  is('the old predicate removed only the two with a code', r.count, 2);
  const left = await db.from('sites').select('site_id');
  is('and left the two without one', left.data.map(x => x.name),
     ['a row that lost its code', 'and another']);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);

})();
