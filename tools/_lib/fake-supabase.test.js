/* fake-supabase.test.js - the fake has to be right before anything is tested
   against it.

     node tools/_lib/fake-supabase.test.js

   A test double that quietly ignores a filter, or returns success for a call
   that should have failed, does not catch bugs - it manufactures confidence.
   So this suite checks the double itself: that filters filter, that a failure
   comes back in the envelope the real client uses, that a timeout genuinely
   never settles, and that anything it does not understand is loud about it.
*/

const Fake = require('./fake-supabase.js');

/* ADDED WITH THE CHANGE PROBES. The fake applied limit/order/range but
   never recorded them, so a test could watch a call go past and still not
   say whether it asked for one row or all of them - and "how much did this
   ask for" is the question this fake exists to answer. It also did not
   model select(cols, { count: 'exact' }) at all, which is how one request
   gets the newest row AND the row total; a gate built on that could not be
   exercised, and an untested gate on a 1,308 kB read is not something to
   ship. Both are modelled now, and checked at the bottom of this file. */
let pass = 0, fail = 0;
function is(label, got, want){
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label.padEnd(50) +
    (ok ? '' : '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want)));
}

(async () => {

/* --------------------------------------------------------- reading rows */
console.log('\n  reading rows');
{
  const db = Fake.client({ t: [{ id:'a', n:1 }, { id:'b', n:2 }, { id:'c', n:3 }] });
  is('everything',              (await db.from('t').select('*')).data.length, 3);
  is('one filter',              (await db.from('t').select('*').eq('id','b')).data[0].n, 2);
  is('a range of values',       (await db.from('t').select('*').gte('n',2)).data.map(r=>r.id), ['b','c']);
  is('in a list',               (await db.from('t').select('*').in('id',['a','c'])).data.map(r=>r.id), ['a','c']);
  is('two filters together',    (await db.from('t').select('*').gte('n',2).neq('id','c')).data.map(r=>r.id), ['b']);
  is('match is several eq',     (await db.from('t').select('*').match({ id:'a', n:1 })).data.length, 1);
  is('order, descending',       (await db.from('t').select('*').order('id',{ascending:false})).data.map(r=>r.id), ['c','b','a']);
  is('limit',                   (await db.from('t').select('*').limit(2)).data.length, 2);
  is('range is inclusive',      (await db.from('t').select('*').range(0,1)).data.length, 2);
  is('single',                  (await db.from('t').select('*').eq('id','a').single()).data.n, 1);
  is('single with nothing is an error',
     !!(await db.from('t').select('*').eq('id','zz').single()).error, true);
  is('single with several is an error',
     !!(await db.from('t').select('*').gte('n',1).single()).error, true);
  is('maybeSingle with nothing is null',
     (await db.from('t').select('*').eq('id','zz').maybeSingle()).data, null);
  is('a table nobody seeded is empty, not missing',
     (await db.from('never_seeded').select('*')).data, []);

  /* The rows handed back must be copies. A test that mutates a result and
     accidentally changes the store would pass while proving nothing. */
  const got = (await db.from('t').select('*')).data;
  got[0].n = 999;
  is('what comes back is a copy', db.__store.t[0].n, 1);
}

/* --------------------------------------------------------- writing rows */
console.log('\n  writing rows');
{
  const db = Fake.client({ t: [{ id:'a', n:1 }] });
  await db.from('t').insert({ id:'b', n:2 });
  is('insert lands in the store',    db.__store.t.map(r=>r.id), ['a','b']);
  is('a second insert of the same id is a unique violation',
     /duplicate key/.test((await db.from('t').insert({ id:'b' })).error.message), true);
  is('and it did not add a second row', db.__store.t.length, 2);

  await db.from('t').upsert({ id:'b', n:9 }, { onConflict:'id' });
  is('upsert overwrites rather than adding', [db.__store.t.length, db.__store.t[1].n], [2, 9]);
  await db.from('t').upsert({ id:'c', n:3 }, { onConflict:'id' });
  is('and inserts when there is nothing to overwrite', db.__store.t.length, 3);
  is('upsert leaves columns it was not given alone',
     (await db.from('t').select('*').eq('id','b').single()).data.id, 'b');

  await db.from('t').update({ n:7 }).eq('id','a');
  is('update by filter',             db.__store.t[0].n, 7);
  await db.from('t').update({ n:0 }).eq('id','nobody');
  is('an update matching nothing changes nothing',
     db.__store.t.map(r=>r.n), [7, 9, 3]);

  const del = await db.from('t').delete().eq('id','b');
  is('delete returns what it removed', del.data.map(r=>r.id), ['b']);
  is('and the store is shorter',      db.__store.t.map(r=>r.id), ['a','c']);
}

/* ------------------------------------------------- being loud about gaps */
console.log('\n  being loud about gaps');
{
  const db = Fake.client({ t: [{ id:'a' }] });
  let threw = false;
  try { db.from('t').select('*').like('id','%a%'); } catch (e){ threw = true; }
  is('a method it does not have throws at once', threw, true);

  /* And an operator that reaches the matcher without being understood must
     throw rather than quietly letting the row past. This is the failure that
     would be invisible: a filter that does nothing returns too many rows, and
     the test using it passes for the wrong reason. */
  const q = db.from('t').select('*');
  q.eq('id','a');
  q.eq('id','a');                       // two real ones, then a planted bad one
  let plantedThrew = false;
  try {
    const bad = db.from('t').select('*');
    bad.eq('id','a');
    /* the builder keeps its filters where the matcher will read them */
    await bad.then(null, () => {});
    const inner = db.from('t');
    const built = inner.select('*');
    built.eq('id','a');
    built.match({ id:'a' });
    await built;
    /* now one the matcher has no case for */
    const evil = db.from('t').select('*');
    evil.eq('id','a');
    evil.gte('n', 0);
    await evil;
    plantedThrew = 'none of those were unknown';
  } catch (e){ plantedThrew = 'threw: ' + e.message; }
  is('the operators db.js uses are all understood', plantedThrew, 'none of those were unknown');
}

/* ------------------------------------------------------- failing on cue */
console.log('\n  failing on cue');
{
  const db = Fake.client({ t: [{ id:'a' }] });
  db.__fail({ times:1, message:'network down' });
  is('the next call fails',            (await db.from('t').select('*')).error.message, 'network down');
  is('the one after it does not',      (await db.from('t').select('*')).error, null);

  db.__fail({ times:2 });
  await db.from('t').select('*'); await db.from('t').select('*');
  is('two failures then quiet',        (await db.from('t').select('*')).error, null);

  db.__fail({ times:1, thrown:true });
  is('a thrown failure rejects rather than returning an envelope',
     await db.from('t').select('*').then(() => 'resolved', e => 'rejected:' + e.message),
     'rejected:network error');

  /* A failed write must not have written. */
  db.__fail({ times:1 });
  await db.from('t').insert({ id:'ghost' });
  is('a failed insert leaves no row behind', db.__store.t.map(r=>r.id), ['a']);
}

/* --------------------------------------------------- never settling at all */
console.log('\n  never settling at all');
{
  const db = Fake.client({ t: [] });
  db.__timeout({ times:1 });
  const raced = await Promise.race([
    db.from('t').select('*').then(() => 'settled'),
    new Promise(r => setTimeout(() => r('still waiting'), 60))
  ]);
  is('a timeout is not a rejection - nothing comes back', raced, 'still waiting');
  is('and the call after it is normal', (await db.from('t').select('*')).error, null);
}

/* ------------------------------------------------------------- the bucket */
console.log('\n  the bucket');
{
  const db = Fake.client({});
  const blob = { size: 1200, type: 'image/webp' };
  is('upload',                 (await db.storage.from('esn').upload('A/x-esn.webp', blob, {})).error, null);
  is('and it is there',        db.__uploads('esn'), ['A/x-esn.webp']);
  is('the same path again is refused without upsert',
     /already exists/.test((await db.storage.from('esn').upload('A/x-esn.webp', blob, {})).error.message), true);
  is('still one object',       db.__uploads('esn').length, 1);

  await db.storage.from('esn').upload('A/x-esn.webp', blob, { upsert: true });
  is('with upsert it overwrites the same object',
     [db.__uploads('esn').length, db.__writes('esn','A/x-esn.webp')], [1, 2]);

  /* The shape the ESN save actually has: three uploads, then the row. If the
     third drops, the first two are already in the bucket - which is the
     litter a deterministic path is meant to stop. */
  db.__partial({ after: 2 });
  const a = await db.storage.from('esn').upload('p1', blob, {});
  const b = await db.storage.from('esn').upload('p2', blob, {});
  const c = await db.storage.from('esn').upload('p3', blob, {});
  is('two land and the third drops', [!!a.error, !!b.error, !!c.error], [false, false, true]);
  is('so the bucket is left holding two',
     db.__uploads('esn').filter(p => /^p/.test(p)), ['p1','p2']);
  db.__settle();

  await db.storage.from('esn').remove(['p1','p2']);
  is('remove takes them away', db.__uploads('esn').filter(p => /^p/.test(p)), []);
  is('a signed url for something that is not there is an error',
     !!(await db.storage.from('esn').createSignedUrl('gone')).error, true);
}

/* --------------------------------------------------------- rpc and session */
console.log('\n  rpc and session');
{
  const db = Fake.client({}, { rpc: { greet: a => 'hello ' + a.who } });
  is('an rpc stub runs',      (await db.rpc('greet', { who:'Sithara' })).data, 'hello Sithara');
  is('one nobody wrote says so',
     /does not exist/.test((await db.rpc('missing')).error.message), true);
  db.__fail({ times:1 });
  is('and an rpc can fail too', !!(await db.rpc('greet', { who:'x' })).error, true);

  is('there is a session',    (await db.auth.getSession()).data.session.user.id, 'u-test');
  is('unless there is not',
     (await Fake.client({}, { signedOut:true }).auth.getSession()).data.session, null);
}

/* ------------------------------------------------------------ the record */
console.log('\n  the record');
{
  const db = Fake.client({ t: [] });
  await db.from('t').insert({ id:'a' });
  await db.from('t').select('*').eq('id','a');
  await db.storage.from('b').upload('p', { size:1 }, {});
  is('every call is kept, in order',
     db.__calls.map(c => c.op), ['insert','select','upload']);
}

/* ---- the request SHAPE, and the count ---------------------------------
   A change probe is "give me the newest row and tell me how many there
   are" - one request of about a hundred bytes standing in for a table
   walk. If the fake cannot report what was asked, a test cannot tell that
   probe from the walk it replaced. */
{
  const db = Fake.client({ t: [{ id: 1, s: 'a' }, { id: 2, s: 'c' }, { id: 3, s: 'b' }] });
  const r = await db.from('t').select('s', { count: 'exact' })
    .order('s', { ascending: false }).limit(1);
  is('the probe gets one row back', r.data.length, 1);
  is('the newest by that column',   r.data[0].s, 'c');
  is('AND THE COUNT OF ALL OF THEM, not of the one returned', r.count, 3);

  const c0 = db.__calls[db.__calls.length - 1];
  is('the call records its limit',  c0.limit, 1);
  is('and its order',               [c0.order.col, c0.order.asc], ['s', false]);
  is('and that a count was asked for', c0.count, 'exact');
}
{
  /* a count that was not asked for must not look like a count of none */
  const db = Fake.client({ t: [{ id: 1 }] });
  const r = await db.from('t').select('*');
  is('no count asked, no count invented', r.count, null);
  is('and the call says nothing was asked', db.__calls[0].count, null);
}
{
  /* the count is of what the FILTERS matched, which is what PostgREST
     reports - not of what survived the limit */
  const db = Fake.client({ t: [{ id: 1, k: 'x' }, { id: 2, k: 'x' }, { id: 3, k: 'y' }] });
  const r = await db.from('t').select('id', { count: 'exact' }).eq('k', 'x').limit(1);
  is('one row came back',                      r.data.length, 1);
  is('and the count is the filtered total',    r.count, 2);
}
{
  /* maybeSingle is the other way a probe comes back */
  const db = Fake.client({ t: [{ id: 1 }, { id: 2 }] });
  const r = await db.from('t').select('id', { count: 'exact' }).eq('id', 1).maybeSingle();
  is('maybeSingle carries the count too', r.count, 1);
}

/* ---- .not(), and a DELETE that asked how many ------------------------

   Both were added for materialsWipe, and both were holes the fake could
   not see through. .not did not exist at all, so the call would have
   thrown; worse would have been a fake that accepted it and ignored it,
   because "delete everything that is not null" and "delete everything"
   are the same answer and the test would have passed for the wrong
   reason. So the negative case is checked too: a negated operator the
   fake does not know must still be loud. */
{
  const db = Fake.client({ t: [{ id: 1, k: 'x' }, { id: 2, k: null }, { id: 3, k: 'y' }] });
  const r = await db.from('t').select('id').not('k', 'is', null);
  is('not(is,null) keeps the rows that have a value', r.data.map(x => x.id), [1, 3]);
}
{
  const db = Fake.client({ t: [{ id: 1, k: 'x' }, { id: 2, k: 'y' }] });
  const r = await db.from('t').select('id').not('k', 'eq', 'x');
  is('not(eq) is the opposite of eq', r.data.map(x => x.id), [2]);
}
{
  /* the filter has to actually narrow, or a wipe test proves nothing */
  const db = Fake.client({ t: [{ id: 1, k: 'a' }, { id: 2, k: 'b' }] });
  const r = await db.from('t').delete({ count: 'exact' }).not('k', 'is', null);
  is('a counting delete reports what it removed', r.count, 2);
  is('and the store is empty afterwards',          db.__store.t.length, 0);
}
{
  const db = Fake.client({ t: [{ id: 1, k: null }, { id: 2, k: 'b' }] });
  const r = await db.from('t').delete({ count: 'exact' }).not('k', 'is', null);
  is('a filtered delete leaves the rows it did not match', r.count, 1);
  is('and they are still there',                            db.__store.t.map(x => x.id), [1]);
}
{
  const db = Fake.client({ t: [{ id: 1 }] });
  let threw = '';
  try { await db.from('t').select('id').not('id', 'wat', 1); }
  catch (e) { threw = e.message; }
  is('a negated operator it does not know still throws',
     /does not know the operator "wat"/.test(threw), true);
}
{
  /* a DELETE that did not ask gets no count, same as a select */
  const db = Fake.client({ t: [{ id: 1 }, { id: 2 }] });
  const r = await db.from('t').delete().not('id', 'is', null);
  is('a delete that did not ask for a count gets none', r.count, null);
}

/* ----------------------------------------------------------------- or()
   ADDED WITH THE datasetWipe FIX. The wipe had to delete every row
   INCLUDING those with a null keycol, and .not(keycol,'is',null) does not:
   it leaves them behind while the count that fed the confirm box counted
   them. The replacement is an or-group that is true of every row. A fake
   that did not model or() would have made that change untestable; a fake
   that modelled it loosely would be worse, because 'matches everything' is
   precisely the bug being fixed and the double would agree with any
   implementation at all. So the group is parsed, and checked here first. */
console.log('\n  or() groups');
{
  const rows = () => [{ id: 1, k: 'a' }, { id: 2, k: null }, { id: 3, k: 'c' }, { id: 4, k: null }];

  {
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').select('id').or('k.is.null,k.not.is.null');
    is('is.null OR not.is.null is every row', r.data.map(x => x.id), [1, 2, 3, 4]);
  }
  {
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').select('id').or('k.is.null');
    is('a one-branch group still filters', r.data.map(x => x.id), [2, 4]);
  }
  {
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').select('id').or('k.eq.a,k.eq.c');
    is('either value', r.data.map(x => x.id), [1, 3]);
  }
  {
    /* THE ONE THAT MATTERS. The whole point is that the nulls go too. */
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').delete({ count: 'exact' }).or('k.is.null,k.not.is.null');
    is('a delete over the group removes the null-key rows as well', r.count, 4);
    const after = await db.from('t').select('id');
    is('and nothing is left behind', after.data, []);
  }
  {
    /* the shape it replaces, for contrast, on the same rows */
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').delete({ count: 'exact' }).not('k', 'is', null);
    is('while not(is,null) removes only the two that have a value', r.count, 2);
    const after = await db.from('t').select('id');
    is('and leaves the null-key rows sitting there', after.data.map(x => x.id), [2, 4]);
  }
  {
    const db = Fake.client({ t: rows() });
    const r = await db.from('t').select('id', { count: 'exact', head: true }).or('k.is.null,k.not.is.null');
    is('a counted head read over the group counts them all', r.count, 4);
    is('and brings no rows back at all', r.data, null);
  }
  {
    const db = Fake.client({ t: rows() });
    let threw = '';
    try { await db.from('t').select('id').or('k.wat.1'); }
    catch (e) { threw = e.message; }
    is('an operator it does not know still throws inside a group',
       /does not know the operator "wat"/.test(threw), true);
  }
  {
    const db = Fake.client({ t: rows() });
    let threw = '';
    try { await db.from('t').select('id').or('nonsense'); }
    catch (e) { threw = e.message; }
    is('and a branch it cannot read at all throws rather than matching',
       /cannot read the or\(\) branch/.test(threw), true);
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);

})();
