/* attend-photo.test.js - the day must not drag every photograph back with it.

     node tools/_lib/attend-photo.test.js

   WHAT THIS GUARDS. attend_records.photo_data holds the picture the crew
   phone takes, as a base64 data URI of about 35 kB. attendDay selected it
   alongside everything else, and the page then drew none of it - so every
   open of every day paid for every photograph and showed nothing. A full
   roster of twenty clocking both ends is forty of them: measured on the
   real template, 1,450.9 kB of day view against 55.6 kB without, which is
   twenty-six times the weight.

   So the day is read WITHOUT the pictures, a second id-only request says
   which records have one, and attendPhoto fetches a single picture when
   somebody opens it. All three of those are asserted here, because the
   cheap version and the expensive version render identically - the only
   thing that can tell them apart is what was asked for.

   Nothing here is a real person or a real photograph.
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
const reAsync = src => (src && !/^\s*async/.test(src)) ? 'async ' + src : src;

const daySrc = reAsync(lift(DB_SRC, 'attendDay'));
const picSrc = reAsync(lift(DB_SRC, 'attendPhoto'));
is('attendDay came out of db.js', !!daySrc, true);
is('attendPhoto came out of db.js', !!picSrc, true);

const DAY = '2026-12-21';
const PIC = 'data:image/jpeg;base64,' + 'A'.repeat(35892);

const seed = () => ({
  attend_records: [
    { id: 'C1', day: DAY, kind: 'in',  taken_at: DAY + 'T02:00:00Z', geo: '', photo: '',
      photo_data: PIC, members: ['zz1'], ref: 'C:d1:zz1' },
    { id: 'C2', day: DAY, kind: 'out', taken_at: DAY + 'T12:00:00Z', geo: '', photo: '',
      photo_data: PIC, members: ['zz1'], ref: 'C:d1:zz1' },
    /* filed by hand: a stamp with no picture at all */
    { id: 'M1', day: DAY, kind: 'in',  taken_at: DAY + 'T02:05:00Z', geo: '', photo: '',
      photo_data: '', members: ['zz2'], ref: 'M:office' },
    /* and one whose picture column was never written */
    { id: 'M2', day: DAY, kind: 'in',  taken_at: DAY + 'T02:06:00Z', geo: '', photo: '',
      photo_data: null, members: ['zz3'], ref: 'M:office' },
    /* a different day, which must not come back at all */
    { id: 'X1', day: '2026-12-20', kind: 'in', taken_at: '2026-12-20T02:00:00Z', geo: '',
      photo: '', photo_data: PIC, members: ['zz1'], ref: 'C:d1:zz1' }
  ]
});

function build(extra) {
  const db = Fake.client(Object.assign(seed(), extra || {}));
  const fns = new Function('client', 'tidyAttend', `
    ${daySrc}
    ${picSrc}
    return { attendDay, attendPhoto };
  `)(async () => db, m => String(m));
  return { db, fns };
}

(async () => {

console.log('--- the day is read without the pictures ---');
{
  const { db, fns } = build();
  const out = await fns.attendDay(DAY);
  is('no error', out.error, null);
  is('four stamps for that day', out.records.length, 4);
  is('and nothing from another day', out.records.some(r => r.date !== DAY), false);

  /* THE ASSERTION THAT MATTERS. The expensive version and the cheap one
     return the same rows; what separates them is the column list. */
  const reads = db.__calls.filter(c => c.table === 'attend_records' && c.op === 'select');
  is('the day read does not ask for photo_data', /photo_data/.test(reads[0].cols), false);
  is('nor for the decoy photo column', /\bphoto\b/.test(reads[0].cols), false);
  is('it asks for exactly what the sheet needs', reads[0].cols, 'id,day,kind,taken_at,geo,members,ref');

  /* and no picture is anywhere in what came back */
  is('no record carries an image', out.records.some(r => JSON.stringify(r).indexOf('base64') > -1), false);
}

console.log('\n--- but it still knows which stamps have one ---');
{
  const { db, fns } = build();
  const out = await fns.attendDay(DAY);
  const by = {};
  out.records.forEach(r => { by[r.id] = r.hasPhoto; });
  is('the two from the phone have a photo', [by.C1, by.C2], [true, true]);
  is('the one filed by hand does not', by.M1, false);
  is('and neither does the one with no column written', by.M2, false);

  const probe = db.__calls.filter(c => c.table === 'attend_records' && c.op === 'select')[1];
  is('the probe asks for ids and nothing else', probe.cols, 'id');
  is('and makes the database do the test', probe.filters.some(f =>
    f.col === 'photo_data' && f.op === 'neq'), true);
}

console.log('\n--- one picture, when somebody opens it ---');
{
  const { db, fns } = build();
  const got = await fns.attendPhoto('C1');
  is('the picture comes back whole', got.photo, PIC);
  is('with no error', got.error, null);

  const call = db.__calls[db.__calls.length - 1];
  is('it asked for one column', call.cols, 'photo_data');
  is('for one record', call.filters.filter(f => f.col === 'id' && f.op === 'eq').length, 1);
}
{
  const { fns } = build();
  const got = await fns.attendPhoto('M1');
  is('a stamp with no picture answers empty, not an error', [got.photo, got.error], ['', null]);
}
{
  const { fns } = build();
  const got = await fns.attendPhoto('nope');
  is('a stamp that is not there says so', got.error, 'That record is no longer there.');
  is('and hands back no picture', got.photo, '');
}

console.log('\n--- the day still opens when the probe fails ---');
{
  /* THE SAFE WAY TO BE WRONG. If the second request fails, the sheet should
     lose the camera buttons, not the day. */
  const { db, fns } = build();
  db.__partial({ after: 1 });
  const out = await fns.attendDay(DAY);
  is('the stamps are still there', out.records.length, 4);
  is('no error is raised', out.error, null);
  is('and no stamp claims a photo it cannot prove',
     out.records.some(r => r.hasPhoto), false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);

})();
