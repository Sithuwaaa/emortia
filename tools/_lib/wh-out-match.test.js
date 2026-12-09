/* wh-out-match.test.js - a loose stock line serves as many rows as its
   quantity allows, and both paths into stock choose the same line.

     node tools/_lib/wh-out-match.test.js

   WHAT WENT WRONG. impOutMatch did taken.add(hit.id) on every match, so
   a stock line served exactly one row of an import and was invisible to
   the rest of it. That is right for a serial, which names one physical
   unit, and wrong for a quantity.

   9,000 m of one cable came in on a single GRN line. One outbound row
   part-issued 210 m. The next twelve rows for that code found the pool
   empty and filed as DIRECT ISSUES - rows invented with status 'out',
   which draw nothing down because nothing attaches them to the line.

   WHAT THAT COSTS IS THE STOCK FIGURE, and saying it as "8,790 on
   hand plus 7,630 issued is 16,420 from a 9,000 delivery" was wrong:
   that adds two things that are not addable and hides the fault.
   7,630 m went to sites, only 210 of it off the line, so 1,370 m is
   what is physically left. The database says 8,790 - overstated by
   7,420 m, exactly the quantity that went out as direct issues.
   Over the whole load, 818 rows matched and 127 went direct.

   Two rules were also answering one question. dClose, when he types a
   code and tabs out, took the LARGEST matching loose line; impOutMatch
   took the FIRST the array happened to hold. Both now call bestLoose.

   THE NUMBERS IN THIS FILE ARE SYNTHETIC - the codes and sites are in
   the reserved ranges identifiers.test.js prints when it refuses one.
   That is also why this paragraph does not spell the material range
   out: a run of seven digits beginning 1 reads to that scanner as a
   reservation, and it is right not to be able to tell prose from
   data. The real material codes and serials from the load above are
   not in this repo and must not be. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const page = fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'warehouse.js'), 'utf8')
  .replace(/\r/g, '');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const grab = (re, what) => {
  const m = page.match(re);
  if (!m) { console.log('FAIL could not lift ' + what); process.exit(1); }
  return m[0];
};

/* the three pieces, lifted whole. Each closes on a brace in column 1,
   which is what makes \n\} a safe terminator for it. */
const src = [
  grab(/const today=\(\)=>[^\n]*/, 'today'),
  grab(/function impDate\(v\)\{[\s\S]*?\n\}/, 'impDate'),
  grab(/const impOutAvail=[^\n]*/, 'impOutAvail'),
  grab(/const outAsOf=[^\n]*/, 'outAsOf'),
  grab(/function bestLoose\(cands, leftOf\)\{[\s\S]*?\n\}/, 'bestLoose'),
  grab(/function impOutMatch\(rows,all\)\{[\s\S]*?\n\}/, 'impOutMatch')
].join('\n');
const { bestLoose, impOutMatch, outAsOf } =
  new Function(src + '\nreturn {bestLoose, impOutMatch, outAsOf};')();

is('nothing else came with them',
   /function (dClose|impOutPayload|impoScan|dPickLine)\(/.test(src), false);

/* a stock line, as the page holds one */
let nextId = 1;
const line = (code, qty, extra) => Object.assign(
  { id: nextId++, status: 'in', code, name: 'Part ' + code, qty, sn: '', uom: 'M',
    party: null, drum: null }, extra || {});
const row = (code, qty, sn) => ({ code, qty, sn: sn || '', name: 'Part ' + code });

console.log('--- the 9,000 m line, which is the one that broke ---');
{
  /* one delivery, one line, thirteen rows that take from it */
  const stock = [line('1000000101', 9000)];
  const want = [210, 320, 150, 640, 1200, 80, 95, 410, 1500, 260, 730, 55, 900];
  const rows = impOutMatch(want.map(q => row('1000000101', q)), stock);

  is('every row found the line - it is not spent by the first claim',
     rows.filter(r => r.lineId).length, 13);
  is('none of them filed as a direct issue',
     rows.filter(r => !r.lineId).length, 0);
  is('and they all took the same line, because there is only one',
     [...new Set(rows.map(r => r.lineId))], [stock[0].id]);

  /* the quantity each row saw, which is what the one before it left */
  const saw = rows.map(r => r.stockQty);
  is('the first row sees the whole delivery', saw[0], 9000);
  is('the second sees what the first left', saw[1], 9000 - 210);
  is('the last sees the rest, drawn down by the twelve before it',
     saw[12], 9000 - want.slice(0, 12).reduce((a, b) => a + b, 0));
  is('what was asked for all told is inside the delivery',
     want.reduce((a, b) => a + b, 0) <= 9000, true);
  is('so nothing was invented: issued + remaining = received',
     want.reduce((a, b) => a + b, 0) + saw[12] - want[12], 9000);
}

console.log('\n--- the stock figure the old matcher left behind ---');
{
  /* the shape of the live case, in the reserved range. What matters
     is not that the books look odd - it is that the warehouse
     believes it holds metres it has already sent. */
  const RECEIVED = 9000, OFF_THE_LINE = 210, WENT_DIRECT = 7420;
  const issued = OFF_THE_LINE + WENT_DIRECT;
  is('what actually went to sites', issued, 7630);
  is('so what is physically left is received less issued', RECEIVED - issued, 1370);
  is('but a direct issue draws nothing down, so the line still reads',
     RECEIVED - OFF_THE_LINE, 8790);
  is('and the overstatement is exactly what was invented',
     (RECEIVED - OFF_THE_LINE) - (RECEIVED - issued), WENT_DIRECT);

  /* with the line claimable throughout, every one of those metres
     comes off it and the two figures are the same number */
  const stock = [line('1000000106', RECEIVED)];
  const rows = impOutMatch([210, 1200, 900, 1500, 740, 880, 1100, 1100].map(
    q => row('1000000106', q)), stock);
  const drawn = rows.reduce((a, r) => a + (r.lineId ? r.qty : 0), 0);
  const invented = rows.reduce((a, r) => a + (r.lineId ? 0 : r.qty), 0);
  is('every row comes off the line', invented, 0);
  is('and on hand is received less issued, which is the invariant',
     RECEIVED - drawn, RECEIVED - 7630);
}

console.log('\n--- and when the sheet asks for more than came in ---');
{
  /* the line runs out part way down. The rows that fit match; the rest
     are direct issues, which is the honest answer and the one the
     preview already counts. What must NOT happen is twelve of them
     going direct because the first row spent the line. */
  const stock = [line('1000000102', 500)];
  const rows = impOutMatch([200, 200, 200, 200].map(q => row('1000000102', q)), stock);
  is('the rows that the line can still answer are matched',
     rows.map(r => !!r.lineId), [true, true, true, false]);
  is('the third sees only what is left, not a fresh 500',
     rows[2].stockQty, 100);
  is('and the row past the end sees nothing', rows[3].stockQty, 0);
  is('exactly one row goes direct, not three',
     rows.filter(r => !r.lineId).length, 1);
}

console.log('\n--- a serial is still spent by the row that takes it ---');
{
  const stock = [line('1000000103', 1, { sn: 'ZZSN0001' }),
                 line('1000000103', 1, { sn: 'ZZSN0002' })];
  const rows = impOutMatch([row('1000000103', 1, 'ZZSN0001'),
                            row('1000000103', 1, 'ZZSN0001'),
                            row('1000000103', 1, 'ZZSN0002')], stock);
  is('the first row takes the serial it named', rows[0].lineId, stock[0].id);
  is('a second row naming the same serial gets nothing - it cannot leave twice',
     rows[1].lineId, null);
  is('and the other serial is unaffected', rows[2].lineId, stock[1].id);

  /* the loose branch must not reach a serialised line either */
  const mixed = impOutMatch([row('1000000103', 1)], stock);
  is('a row with no serial does not take a serialised line',
     mixed[0].lineId, null);
}

console.log('\n--- largest first, and it is one rule now ---');
{
  const small = line('1000000104', 50), big = line('1000000104', 9000),
        mid = line('1000000104', 320);
  is('bestLoose takes the largest of three',
     bestLoose([small, big, mid]).id, big.id);
  is('a line with nothing left is not a candidate',
     bestLoose([small, big], L => (L.id === big.id ? 0 : L.qty)).id, small.id);
  is('and when nothing has anything left it returns null',
     bestLoose([small, big], () => 0), null);
  is('ties keep the order they came in',
     bestLoose([line('1000000104', 100), line('1000000104', 100)]).qty, 100);
  is('an empty list is null', bestLoose([]), null);

  /* the import asks through the same helper, so a 320 m row is given
     the 9,000 m line rather than the 50 m one it would have to undo */
  const rows = impOutMatch([row('1000000104', 320)], [small, big, mid]);
  is('so the import takes the largest too', rows[0].lineId, big.id);

  /* and both callers really do go through it */
  const dc = grab(/function dClose\(i,el\)\{[\s\S]*?\n\}/, 'dClose');
  is('dClose chooses through bestLoose', /bestLoose\(loose\)/.test(dc), true);
  is('and no longer sorts for itself', /sort\(\(a,b\)=>\+b\.qty-\+a\.qty\)/.test(dc), false);
  const im = grab(/function impOutMatch\(rows,all\)\{[\s\S]*?\n\}/, 'impOutMatch');
  is('impOutMatch chooses through bestLoose', /bestLoose\(/.test(im), true);
  is('and no longer takes the first thing in the array',
     /pool\.find\(L=>!taken\.has/.test(im), false);
}

console.log('\n--- and it cannot have left before it arrived ---');
{
  /* 97 items came back from sites on IBR notes and all 97 went out
     again, 22 of them on outbound notes dated BEFORE the return. The
     cause was defect 1 - the bulk lines were spent after one claim
     each, so the matcher reached for the returned singles instead -
     and the fix above should stop it. Should is not a guarantee. */
  const old = line('1000000107', 100, { inDate: '2026-09-01' });
  const back = line('1000000107', 100, { inDate: '2026-12-08' });

  const early = impOutMatch([row('1000000107', 10)], [back, old]);
  early[0] = impOutMatch([Object.assign(row('1000000107', 10), { _date: '2026-10-04' })],
                         [back, old])[0];
  is('a note dated October cannot reach stock that came back in December',
     early[0].lineId, old.id);

  const late = impOutMatch([Object.assign(row('1000000107', 10), { _date: '2026-12-09' })],
                           [back, old]);
  is('a note dated after the return takes the larger line as usual',
     late[0].lineId, back.id);

  const onTheDay = impOutMatch([Object.assign(row('1000000107', 10), { _date: '2026-12-08' })],
                                [back, old]);
  is('arriving and leaving on the same day is allowed', onTheDay[0].lineId, back.id);

  /* a serial names one object, but the sheet naming it is still the
     page matching rather than him pointing at a thing on a shelf */
  const sn = line('1000000108', 1, { sn: 'ZZSN0009', inDate: '2026-12-08' });
  const snEarly = impOutMatch(
    [Object.assign(row('1000000108', 1, 'ZZSN0009'), { _date: '2026-10-04' })], [sn]);
  is('nor can a serial be issued before it came in', snEarly[0].lineId, null);

  /* a line this page could not date is not a line from the future */
  const undated = line('1000000109', 100, {});
  const u = impOutMatch([Object.assign(row('1000000109', 10), { _date: '2026-01-01' })], [undated]);
  is('a line with no date is still available, not quietly sent direct',
     u[0].lineId, undated.id);

  is('outAsOf: after is refused', outAsOf({ inDate: '2026-12-08' }, '2026-10-04'), false);
  is('before is allowed', outAsOf({ inDate: '2026-09-01' }, '2026-10-04'), true);
  is('the same day is allowed', outAsOf({ inDate: '2026-10-04' }, '2026-10-04'), true);
  is('no line date means no opinion', outAsOf({ inDate: '' }, '2026-10-04'), true);
  is('and no note date means no opinion either',
     outAsOf({ inDate: '2026-12-08' }, ''), true);

  /* the typed path reads the rule too */
  const dc = grab(/function dClose\(i,el\)\{[\s\S]*?\n\}/, 'dClose');
  is('dClose filters its loose candidates by the note date',
     /outAsOf\(L,\(nDn&&nDn\.date\)\|\|today\(\)\)/.test(dc), true);
}

console.log('\n--- the things the matcher was always right to refuse ---');
{
  const drum = line('1000000105', 400, { drum: { name: 'ZZ-DRUM-1' } });
  const gone = line('1000000105', 400, { status: 'out' });
  const party = line('1000000105', 400, { party: 'A company' });
  const ok = line('1000000105', 400);
  const rows = impOutMatch([row('1000000105', 10)], [drum, gone, party, ok]);
  is('a drum is never matched, a reading is not a spreadsheet column',
     rows[0].lineId !== drum.id, true);
  is('nor is a line that has already gone out', rows[0].lineId !== gone.id, true);
  is('nor one held for a third party', rows[0].lineId !== party.id, true);
  is('the plain loose line is the one taken', rows[0].lineId, ok.id);

  /* and a drum is not quietly drawn down by the pool either */
  const again = impOutMatch([row('1000000105', 10), row('1000000105', 10)], [drum, ok]);
  is('two rows both take the loose line, the drum is untouched',
     again.map(r => r.lineId), [ok.id, ok.id]);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
