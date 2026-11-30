/* wh-import.test.js - what the importer does with a row that is short
   of something.

     node tools/_lib/wh-import.test.js

   WHY THIS EXISTS. The importer grew a fallback - a material code with
   no description becomes its own name - and the reason given for it was
   that 96 rows of his inbound sheet were in that state. None were. The
   96 came from a reader that was pulling every value one column left of
   where the file put it (fixed in xlsx.js; asserted in xlsx.test.js), so
   reservation numbers were being read as codes and codes as
   descriptions. With the reader right, his inbound sheet has 1032 rows
   with a code and a description, 129 with a description and no code,
   and none at all with a code and no description.

   So the fallback was kept on its merits rather than on that evidence:
   a sheet of codes without descriptions is an ordinary thing to be
   handed, and the alternative is refusing the whole upload over it.
   That decision is only honest if the thing it preserves actually
   works, which is what this file is for. A feature kept "just in case"
   and never exercised is indistinguishable from dead code.

   AND NOTHING SHORT OF A NAME SHOULD STOP THE REST. He asked for this
   directly: a row missing a site ID, a date, a reservation or a serial
   is imported with that space left empty, not refused. The assertions
   below hold the importer to it field by field, because "it seemed to
   work on the sheet I had" is how the last fault survived.

   Nothing here touches his spreadsheets. Every site ID, material code,
   reservation and serial below comes from the reserved synthetic
   ranges, which identifiers.test.js knows by shape - the ranges are
   written out in that file rather than here, because spelling a code
   prefix out in prose puts a seven-digit run in the file that reads as
   a reservation and trips the very guard it was describing. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const src = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* the real functions, lifted out of the page and run here */
const grab = (re, what) => {
  const m = src.match(re);
  if (!m) { console.log('FAIL could not find ' + what + ' in warehouse.js'); fail++; return ''; }
  return m[0];
};
const sandbox = [
  grab(/const IMP_FIELDS=\[[\s\S]*?\n\];/, 'IMP_FIELDS'),
  grab(/const impNorm=[^\n]*/, 'impNorm'),
  grab(/function impField\(header\)\{[\s\S]*?\n\}/, 'impField'),
  grab(/function impDate\(v\)\{[\s\S]*?\n\}/, 'impDate'),
  grab(/const impCountsRow=[\s\S]*?\n\};/, 'impCountsRow'),
  grab(/function impPlan\(rows\)\{[\s\S]*?\n\}/, 'impPlan'),
  grab(/function impRows\(plan\)\{[\s\S]*?\n\}/, 'impRows'),
  grab(/const IMP_ORDER=[^\n]*/, 'IMP_ORDER')
].join('\n');

const MC = new Map();
const made = new Function('MC', 'siteLookup', 'shortCat', 'pad', 'nIn',
  sandbox + '; return {impPlan,impRows,impField};');
const { impPlan, impRows } = made(MC, c => (c === 'ZZ0001' ? 'Synthetic site one' : ''),
  c => c || 'Other', (n, w = 2) => String(n).padStart(w, '0'), { type: 'IN' });

const HEAD = ['Site ID', 'Material Code', 'Description', 'UOM', 'Qty', 'SN',
  'Reservation No/Box No', 'Inbound Date', 'Project', 'WH'];
/* one row in, the parsed row out */
const one = cells => { const plan = impPlan([HEAD, cells]); return { plan, rows: impRows(plan) }; };

console.log('--- a code with no description keeps the sheet moving ---');
{
  MC.clear();
  const { rows } = one(['ZZ0001', '1000000301', '', 'EA', '2', '', '1700001', '', 'Demo One', 'ZZWH-A']);
  is('the row is not thrown away', rows.length, 1);
  is('the code stands in as the name', rows[0].name, '1000000301');
  is('and it is flagged, not silently renamed', rows[0].namedFromCode, true);
  is('it is marked as not yet known', rows[0].known, false);
  is('the code itself is untouched', rows[0].code, '1000000301');
}

console.log('\n--- but only when nothing better is available ---');
{
  MC.clear();
  MC.set('1000000302', { code: '1000000302', name: 'Synthetic radio', cat: 'RRU' });
  const known = one(['ZZ0001', '1000000302', '', 'EA', '1', '', '', '', '', '']).rows[0];
  is('a code the catalogue knows takes the catalogue name', known.name, 'Synthetic radio');
  is('so the fallback does not fire for it', !!known.namedFromCode, false);
  is('and the row counts as known', known.known, true);

  const described = one(['ZZ0001', '1000000303', 'Synthetic antenna', 'EA', '1', '', '', '', '', '']).rows[0];
  is('a row with a description keeps it', described.name, 'Synthetic antenna');
  is('and the fallback leaves it alone', !!described.namedFromCode, false);

  /* 129 of his inbound rows and 116 outbound: a description, no code */
  const noCode = one(['ZZ0001', '', 'Synthetic duct', 'EA', '3', '', '', '', '', '']).rows[0];
  is('a description with no code is imported as it stands', [noCode.name, noCode.code],
     ['Synthetic duct', '']);
  is('and is not pretending to be named from a code', !!noCode.namedFromCode, false);
}

console.log('\n--- a missing field is left empty, it does not stop the row ---');
{
  MC.clear();
  /* everything optional blank at once: no site, no serial, no
     reservation, no date, no project, no warehouse */
  const r = one(['', '1000000304', 'Synthetic bracket', '', '', '', '', '', '', '']).rows[0];
  is('the row survives with only a description', !!r, true);
  is('site is empty, not missing', r.site, '');
  is('serial is empty', r.sn, '');
  is('reservation is empty', r.res, '');
  is('date is empty', r._date, '');
  is('project is empty', r._project, '');
  is('warehouse is empty', r._wh, '');
  is('unit falls back to EA rather than blocking', r.uom, 'EA');
  is('a blank quantity becomes one, not zero', r.qty, 1);

  /* and the fields that ARE there still land */
  const s = one(['ZZ0001', '', 'Synthetic duct', 'M', '60', 'ZZSN0001', '1700009', '2026-03-02', 'Demo One', 'ZZWH-B']).rows[0];
  is('a full row keeps every value it was given',
     [s.site, s.name, s.uom, s.qty, s.sn, s.res, s._date, s._project, s._wh],
     ['ZZ0001', 'Synthetic duct', 'M', 60, 'ZZSN0001', '1700009', '2026-03-02', 'Demo One', 'ZZWH-B']);
  is('and a known site fills its name in', s.siteName, 'Synthetic site one');
}

console.log('\n--- an empty line is dropped, and said so ---');
{
  MC.clear();
  const plan = impPlan([HEAD,
    ['ZZ0001', '1000000305', 'Synthetic panel', 'EA', '1', '', '', '', '', ''],
    ['ZZ0002', '', '', '', '', '', '', '', '', ''],
    ['', '', '', 'EA', '2', '', '', '', '', ''],
    ['ZZ0003', '', 'Synthetic strut', 'EA', '1', '', '', '', '', '']]);
  const rows = impRows(plan);
  is('only the rows with something in them come back', rows.length, 2);
  is('they are the right two', rows.map(r => r.name), ['Synthetic panel', 'Synthetic strut']);
  /* THE POINT: the two that went are counted, so the preview can say
     so. A silent drop makes the sheet and the preview disagree with
     nothing to explain the difference. */
  is('and the ones that went are counted on the plan', plan.empty, 2);
}

console.log('\n--- the counts row under his header is still skipped ---');
{
  MC.clear();
  const plan = impPlan([HEAD,
    ['839', '1032', '1161', '1161', '1161', '880', '684', '1127', '1161', '1161'],
    ['ZZ0001', '1000000306', 'Synthetic clamp', 'EA', '1', '', '', '', '', '']]);
  const rows = impRows(plan);
  is('the tally line is not imported as stock', rows.length, 1);
  is('and it is reported', plan.counts, 1);
}

/* ====================================================================
   MATCHING AN OUTBOUND ROW TO WHAT IS ON THE SHELF
   ====================================================================
   An imported outbound row used to be filed as a direct issue every
   time: the note recorded that the material left, but no stock row was
   drawn down, so the warehouse went on holding things it had already
   issued. The importer now matches each row to a stock line.

   The rules are deliberately timid, and these assertions are mostly
   about what it must REFUSE to match, because the cost of a wrong
   match is the wrong physical object leaving the building. A test that
   only proves the happy case would pass just as well on a matcher that
   grabs the first line sharing a code. */
{
  const impOutMatch = new Function('lines',
    (src.match(/const impOutAvail=[^\n]*/) || [''])[0] + '\n'
    + (src.match(/function impOutMatch\(rows,all\)\{[\s\S]*?\n\}/) || [''])[0]
    + '; return impOutMatch;')();

  const L = (id, code, sn, qty, extra) => Object.assign(
    { id, code, sn: sn || '', qty, status: 'in', party: '', drum: null }, extra || {});
  const stock = [
    L(1, '1000000601', '', 10),                 /* loose, no serial */
    L(2, '1000000601', '', 4),                  /* a second of the same */
    L(3, '1000000602', 'ZZSN0001', 1),          /* serialised */
    L(4, '1000000602', 'ZZSN0002', 1),          /* and another */
    L(5, '1000000603', '', 25, { drum: { name: 'ZZDRUM1', cur: 25 } }),
    L(6, '1000000604', '', 7, { status: 'out' }),
    L(7, '1000000605', '', 3, { party: 'ZZ Party A' })
  ];
  const row = o => Object.assign({ code: '', sn: '', qty: 1 }, o);

  console.log('\n--- an outbound row is matched to a stock line ---');
  {
    const r = impOutMatch([row({ code: '1000000601', qty: 2 })], stock);
    is('a loose line with the same code is taken', r[0].lineId, 1);
    is('and how much is on it comes back too', r[0].stockQty, 10);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN0002' })], stock);
    is('a serial matches its own line, not the first with that code', r[0].lineId, 4);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'zzsn0001' })], stock);
    is('and the serial match ignores case', r[0].lineId, 3);
  }

  console.log('\n--- and these it must refuse ---');
  {
    const r = impOutMatch([row({ code: '1000000602' })], stock);
    is('a row with no serial does not take a serialised line', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN9999' })], stock);
    is('a serial the shelf has never seen is not in stock', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000603', qty: 5 })], stock);
    is('cable on a drum is never matched automatically', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000604' })], stock);
    is('a line already issued is not in stock', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000605' })], stock);
    is('nor is one sitting with a third party', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000699' })], stock);
    is('a code the shelf does not carry is not in stock', r[0].lineId, null);
  }

  console.log('\n--- and one line cannot go out twice ---');
  {
    const r = impOutMatch([row({ code: '1000000601', qty: 1 }),
                           row({ code: '1000000601', qty: 1 }),
                           row({ code: '1000000601', qty: 1 })], stock);
    is('two rows for one code take two different lines',
       [r[0].lineId, r[1].lineId], [1, 2]);
    is('and the third finds nothing left to claim', r[2].lineId, null);
    is('so no line is claimed twice',
       new Set(r.map(x => x.lineId).filter(Boolean)).size,
       r.filter(x => x.lineId).length);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN0001' }),
                           row({ code: '1000000602', sn: 'ZZSN0001' })], stock);
    is('the same serial cannot be issued twice either',
       [r[0].lineId, r[1].lineId], [3, null]);
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
