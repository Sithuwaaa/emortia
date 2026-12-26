/* wh-ledger-invariant.test.js - the ledger and the derived figure must agree.

     node tools/_lib/wh-ledger-invariant.test.js

   THE INVARIANT, for every code:

       (IBN + IBR) - (OBS + OBT) + SRN     from wh_lines   the LEDGER
       ==  inQty - direct                  from wh_items   the DERIVED figure

   wh_lines is the authority. It is the append-only record of what came in on
   a note and what went out on a note, and it has been right every time the
   derived figure has not. wh_items carries the stored quantity and stock()
   derives Left from it as inQty - direct. The two agree only while every
   issue is either drawn down from the stock row or flagged source='direct'.
   Unset one of those flags and the derived figure RISES by that quantity
   while the ledger does not move - the stock row was never decremented, so
   nothing else changes and nothing complains.

   That is what happened to one cable code on 23 December 2026: two out rows of
   640 m and 770 m stopped reading 'direct', the tile overstated by 1,410 m,
   and it took three days to find because source changes are not logged.
   "the live shape" below is that case, at its live quantities.

   WHY THE + SRN TERM IS NOT OPTIONAL, AND WHY IT IS ASSERTED AND NOT
   COMMENTED. A site return comes back in on an IBR note and raises the
   stored quantity. Drop the returns term and the invariant reports every
   code that has ever taken a return - 22 of 110 on the day this was written
   - and the one real failure is lost among them. A check that cries wolf on
   a fifth of the codes is a check that gets switched off. So "the returns
   term is load-bearing" below runs the SAME rows BOTH ways and asserts that
   the term is what makes the difference. Remove it from the formula and this
   file goes red, not quiet.

   WHAT THIS CANNOT DO, AND WHAT DOES IT INSTEAD. It cannot see the database.
   The suite runs offline and on a clean checkout in CI, so a live version of
   this would have to skip, and a skipping test is how this repository lost
   coverage once already. The split is the one rls-probe.sql already uses:

     - this file holds the DEFINITION - the arithmetic, the three prefix
       families, the returns term, and the shape of the live failure;
     - supabase/probes/ledger-invariant.sql holds it AGAINST THE DATA, by
       hand, and prints the codes that disagree.

   The last block below reads that probe and asserts the two have not drifted
   apart: every prefix family this file knows must appear in it, the returns
   term must be in its arithmetic, and its summary must still carry the
   control column that proves the returns term is doing something. A probe
   that quietly lost a prefix family would pass while dropping those
   quantities out of the sum.

   RESERVED IDENTIFIERS ONLY. The material codes are from the invented low
   block and the sites are ZZ##. The QUANTITIES are the live ones - they are
   arithmetic, not identifiers, and the case turns on them being the real
   shape. Same convention as wh-left-derived.test.js. */

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ------------------------------------------------------------------ THE
   DEFINITION. One function, two arms. `withReturns:false` is the CONTROL -
   it exists so the returns term can be proved load-bearing rather than
   asserted to be. Nothing in the page calls this; the page's figure comes
   from stock(). This is the check on stock()'s inputs, not a second
   derivation of its output - it never computes Left. */

const FAMILY = {
  in:  /^(GRN|TW-IBN)/,          // inbound new stock
  ret: /^(SRN|RTN|TW-IBR)/,      // inbound site return
  out: /^(OBN|TW-OBS|TW-OBT)/,   // outbound, to a site or a third party
};

const familyOf = noteId => {
  for (const k of ['in', 'ret', 'out']) if (FAMILY[k].test(noteId)) return k;
  return 'unknown';
};

const invariant = (lines, items, opt) => {
  const withReturns = !opt || opt.withReturns !== false;
  const byId = new Map(items.map(r => [r.id, r]));
  const ledger = new Map(), derived = new Map();
  const unknown = [];
  const bump = (m, code, k, q) => {
    if (!m.has(code)) m.set(code, { in: 0, ret: 0, out: 0, inQty: 0, direct: 0 });
    m.get(code)[k] += q;
  };

  for (const L of lines) {
    const it = byId.get(L.item_id);
    const code = (it && it.code) || '<no code>';
    const fam = familyOf(L.note_id);
    if (fam === 'unknown') { unknown.push({ note_id: L.note_id, qty: L.qty }); continue; }
    bump(ledger, code, fam, L.qty);
  }
  for (const r of items) {
    const code = r.code || '<no code>';
    if (r.status === 'in') bump(derived, code, 'inQty', r.qty);
    else if (r.status === 'out' && r.source === 'direct') bump(derived, code, 'direct', r.qty);
    else bump(derived, code, 'inQty', 0);   // the code exists, at zero
  }

  const codes = [...new Set([...ledger.keys(), ...derived.keys()])].sort();
  const all = [], disagree = [];
  for (const code of codes) {
    const l = ledger.get(code) || { in: 0, ret: 0, out: 0 };
    const d = derived.get(code) || { inQty: 0, direct: 0 };
    const led = l.in - l.out + (withReturns ? l.ret : 0);
    const der = d.inQty - d.direct;
    const row = { code, ledger: led, derived: der, gap: led - der };
    all.push(row);
    if (led !== der) disagree.push(row);
  }
  return { codes: codes.length, all, disagree, unknown };
};

/* ---------------------------------------------------------- an ordinary code
   One intake, one ordinary issue drawn down from the stock row, one direct
   issue that deliberately never touches it. The two sides agree. */

const plainLines = [
  { note_id: 'TW-IBN-26-11-0001', item_id: 1, qty: 500 },
  { note_id: 'TW-OBS-26-11-0010', item_id: 2, qty: 120 },
  { note_id: 'TW-OBS-26-11-0011', item_id: 3, qty: 80 },
];
const plainItems = [
  { id: 1, code: '1000000743', status: 'in',  source: 'new',    qty: 380 },
  { id: 2, code: '1000000743', status: 'out', source: 'new',    qty: 120 },
  { id: 3, code: '1000000743', status: 'out', source: 'direct', qty: 80 },
];
{
  const r = invariant(plainLines, plainItems);
  is('an ordinary code agrees', r.disagree, []);
  is('  ledger 500 - 200 = 300, derived 380 - 80 = 300', r.all,
     [{ code: '1000000743', ledger: 300, derived: 300, gap: 0 }]);
}

/* ------------------------------------------------- the returns term is load-
   bearing. A site return comes back in on an IBR note and raises the stored
   quantity. These rows are CORRECT. Counted with returns they agree; counted
   without, this code is reported - falsely. That is the whole argument for
   the term, run rather than written down.

   The quantities are the shape of a real returning code: received 134,
   returned 7, issued 68, stored row 73. */

const retLines = [
  { note_id: 'TW-IBN-26-10-0004', item_id: 11, qty: 134 },
  { note_id: 'TW-OBS-26-10-0020', item_id: 12, qty: 68 },
  { note_id: 'TW-IBR-26-11-0003', item_id: 13, qty: 7 },
];
const retItems = [
  { id: 11, code: '1000000500', status: 'in',  source: 'new',    qty: 66 },
  { id: 12, code: '1000000500', status: 'out', source: 'new',    qty: 68 },
  { id: 13, code: '1000000500', status: 'in',  source: 'return', qty: 7 },
];
{
  const withR    = invariant(retLines, retItems);
  const withoutR = invariant(retLines, retItems, { withReturns: false });
  is('a returned code agrees WITH the returns term', withR.disagree, []);
  is('and is falsely reported WITHOUT it', withoutR.disagree,
     [{ code: '1000000500', ledger: 66, derived: 73, gap: -7 }]);
  is('  the false gap is exactly the return', withoutR.disagree[0].gap, -7);
}

/* ------------------------------------------------------------- the live shape
   The failing code as it stands on 27 December 2026 - it is named in the probe's
   output and not here, because this file is public. Nine thousand metres came in
   on one note and 7,630 went out on notes; 210 of that was drawn down from
   the stock row, leaving it at 8,790, and the rest was issued direct. Two of
   the direct rows - 640 and 770 - stopped reading 'direct', so `direct` fell
   from 7,420 to 6,010 and Left rose from 1,370 to 2,780 with nothing else
   moving.

   BOTH STATES ARE HERE. The corrected rows agree; the live rows are reported
   with gap -1,410. If a future reading of this invariant could not tell the
   two apart, the first case below would still pass and the second would not. */

const liveLines = [
  { note_id: 'TW-IBN-26-09-0006', item_id: 100, qty: 9000 },
  { note_id: 'TW-OBS-26-12-0001', item_id: 101, qty: 210 },
  { note_id: 'TW-OBS-26-12-0002', item_id: 102, qty: 6010 },
  { note_id: 'TW-OBS-26-12-0003', item_id: 103, qty: 640 },
  { note_id: 'TW-OBS-26-12-0004', item_id: 104, qty: 770 },
];
const liveItems = flag => ([
  { id: 100, code: '1000000743', status: 'in',  source: 'new',    qty: 8790 },
  { id: 101, code: '1000000743', status: 'out', source: 'new',    qty: 210 },
  { id: 102, code: '1000000743', status: 'out', source: 'direct', qty: 6010 },
  { id: 103, code: '1000000743', status: 'out', source: flag,     qty: 640 },
  { id: 104, code: '1000000743', status: 'out', source: flag,     qty: 770 },
]);
{
  const good = invariant(liveLines, liveItems('direct'));
  const bad  = invariant(liveLines, liveItems('new'));
  is('the live shape, rows correct, agrees', good.disagree, []);
  is('  both sides read 1,370', good.all,
     [{ code: '1000000743', ledger: 1370, derived: 1370, gap: 0 }]);
  is('the live shape, two flags unset, is caught', bad.disagree,
     [{ code: '1000000743', ledger: 1370, derived: 2780, gap: -1410 }]);
  is('  the gap is the two rows, 640 + 770', bad.disagree[0].gap, -(640 + 770));
  is('  the ledger did not move, only the derived figure did',
     [good.all[0].ledger, bad.all[0].ledger, good.all[0].derived, bad.all[0].derived],
     [1370, 1370, 1370, 2780]);
}

/* ------------------------------------------------------- an unknown prefix is
   a finding, not a rounding. A note number in none of the three families is
   dropped by the arithmetic - every quantity on it vanishes from the ledger
   side and the invariant then passes while the sum is short. Add a fifth
   prefix to the numbering and this is what says so. */
{
  const r = invariant(
    plainLines.concat([{ note_id: 'TW-XYZ-27-01-0001', item_id: 2, qty: 999 }]),
    plainItems);
  is('an unknown prefix is reported', r.unknown,
     [{ note_id: 'TW-XYZ-27-01-0001', qty: 999 }]);
  is('  and the codes it would have moved still agree, which is why it must be read',
     r.disagree, []);
  is('every family this file knows is matched',
     ['GRN-26-01-0001', 'TW-IBN-26-01-0001', 'SRN-26-01-0001', 'RTN-26-01-0001',
      'TW-IBR-26-01-0001', 'OBN-26-01-0001', 'TW-OBS-26-01-0001',
      'TW-OBT-26-01-0001'].map(familyOf),
     ['in', 'in', 'ret', 'ret', 'ret', 'out', 'out', 'out']);
}

/* --------------------------------------------------------- the probe has not
   drifted. The live arm is a separate file in a separate language; nothing
   but this makes the two say the same thing. */
{
  const P = path.join(__dirname, '..', '..', 'supabase', 'probes', 'ledger-invariant.sql');
  /* CRLF-normalised: git rewrites these files on this machine, and an anchored
     pattern then matches nothing. See wh-source-log.test.js. */
  const sql = fs.readFileSync(P, 'utf8').split('\r\n').join('\n');
  const families = sql.match(/\^\([A-Z|-]+\)/g) || [];
  is('the probe carries all three prefix families', families.sort(),
     ['^(GRN|TW-IBN)', '^(OBN|TW-OBS|TW-OBT)', '^(SRN|RTN|TW-IBR)',
      '^(GRN|TW-IBN)', '^(OBN|TW-OBS|TW-OBT)', '^(SRN|RTN|TW-IBR)',
      '^(GRN|TW-IBN)', '^(OBN|TW-OBS|TW-OBT)', '^(SRN|RTN|TW-IBR)'].sort());
  is('the probe adds the returns term back',
     /\+ coalesce\(l\.returned, 0\)/.test(sql), true);
  is('the probe keeps the control column that proves the term does something',
     /fails_without_returns/.test(sql), true);
  is('the probe reports unknown prefixes before anything else',
     sql.indexOf('UNKNOWN PREFIX') < sql.indexOf('as gap'), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
