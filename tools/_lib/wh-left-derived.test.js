/* wh-left-derived.test.js - Left and Received are DERIVED FROM the stored row.

     node tools/_lib/wh-left-derived.test.js

   WHAT THIS GUARDS. The Overview says a code has 1,370 m left. The table
   row it is computed from says 8,790. Sooner or later someone will decide
   those two should agree and write the page's answer into the row.

   THEY ARE NOT THE SAME QUESTION. The stored quantity is what was BOOKED
   IN, less the ordinary draw-downs taken from it. A DIRECT ISSUE - material
   that reached site before the warehouse booked it in - is a row of its own
   and deliberately never draws the stock row down. So the two part company
   by exactly the direct issues outstanding, and both are right for what
   they mean.

   WHY IT IS DESTRUCTIVE AND NOT MERELY POINTLESS. stock() derives BOTH
   public figures from that stored quantity:

       left = inQty - direct
       recv = inQty + outQty - direct

   so writing a derived figure back into it feeds the output into the input.
   Put 1,370 into the row and the next load reads left = 1,370 - 7,420 =
   -6,050 and recv = 1,580. The correction is the thing that breaks it. That
   round trip is reproduced below, at "the trap", so the idea fails a test
   rather than a month of stock figures.

   HOW IT FAILS IF THE ASSUMPTION GOES. The shape of the case is the live
   one - one ordinary issue and twelve direct ones against a single intake -
   and the stored row is then moved on its own. If a future stock() computed
   Left from the out rows alone, every figure below would still look sane
   while "the stored row is what moves them" and "the trap" both fail. That
   is the point: those two are the assumption, stated as assertions.

   RESERVED IDENTIFIERS ONLY. 1000000743 and the ZZ01xx sites are from the
   synthetic ranges. The quantities are the live ones - they are arithmetic,
   not identifiers, and the whole case turns on them being the real shape.

   See supabase/088_wh_items_qty_meaning.sql, which says the same thing to
   anyone reading the schema instead of this. */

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

const grab = re => {
  const m = src.match(re);
  if (!m) throw new Error('not found in warehouse.js: ' + re);
  return m[0];
};

/* the shipped stock(), run over lines we hand it */
const makeStock = grab(/function stock\(\)\{[\s\S]*?\n\}/);
const runStock = (lines, mins = {}, proj = '') => new Function(
  'lines', 'mins', 'proj',
  'const inProj = L => !proj || L.project===proj;\n' + makeStock + '\nreturn stock();'
)(lines, mins, proj);

/* ---------------- the case, in the reserved ranges ---------------- */
const CODE = '1000000743';
const NAME = 'ZZ PWR CBL SYNTH 10AWG 2CORE';
const base = { code: CODE, name: NAME, cat: 'Cables', uom: 'M', project: 'ZZ Synth D2', drum: null, party: null };

let nextId = 1;
const inRow = qty => ({ ...base, id: nextId++, qty, status: 'in', source: 'new', loc: 'ZZ-01', pending: false });
const ordinary = (qty, site) => ({ ...base, id: nextId++, qty, status: 'out', source: 'new', site, pending: false });
const direct = (qty, site) => ({ ...base, id: nextId++, qty, status: 'out', source: 'pending', site, pending: true });

/* 9,000 came in. 210 was issued the ordinary way, so the stored row was
   drawn down to 8,790. The other twelve notes went out as direct issues
   and left it alone. Two of them went to the same site, so thirteen out
   rows stand at twelve sites. */
const DIRECTS = [
  [640, 'ZZ0101'], [770, 'ZZ0102'], [240, 'ZZ0103'], [160, 'ZZ0104'],
  [220, 'ZZ0105'], [1280, 'ZZ0106'], [450, 'ZZ0107'], [150, 'ZZ0107'],
  [630, 'ZZ0108'], [660, 'ZZ0109'], [420, 'ZZ0110'], [1800, 'ZZ0111'],
];
const freshLines = () => {
  nextId = 1;
  return [inRow(8790), ordinary(210, 'ZZ0112'), ...DIRECTS.map(([q, s]) => direct(q, s))];
};
const S = lines => runStock(lines).get(CODE);

console.log('--- the three figures the page shows ---');
{
  const s = S(freshLines());
  is('the stored rows still say 8,790', s.inQty, 8790);
  is('of what went out, this much never drew the row down', s.direct, 7420);
  is('Received', s.recv, 9000);
  is('Issued', s.outQty, 7630);
  is('Left', s.left, 1370);
  is('Received is Left plus Issued', s.left + s.outQty, s.recv);
  is('at this many sites', s.sites.size, 12);
}

console.log('\n--- the stored row is what moves them ---');
{
  /* the assumption the whole thing rests on: change the booked quantity
     and BOTH derived figures move with it, one for one. A stock() that
     stopped reading the stored row would still pass everything above. */
  const more = freshLines();
  more[0].qty += 500;
  const s = S(more);
  is('500 more booked in raises Left by 500', s.left, 1870);
  is('and raises Received by 500', s.recv, 9500);
  is('while Issued does not move', s.outQty, 7630);

  const none = freshLines().slice(1);          // the intake never happened
  const t = S(none);
  is('with no stored row at all, Left is what is owed inward', t.left, -7420);
  is('and Received is only what was drawn from stock', t.recv, 210);
}

console.log('\n--- what each kind of row does ---');
{
  const a = S(freshLines());
  const withOrdinary = freshLines();
  withOrdinary[0].qty -= 100;                  // an ordinary issue draws the row down
  withOrdinary.push(ordinary(100, 'ZZ0113'));
  const b = S(withOrdinary);
  is('an ordinary issue takes 100 off Left', a.left - b.left, 100);
  is('and leaves Received where it was', b.recv, a.recv);

  const withDirect = freshLines();
  withDirect.push(direct(100, 'ZZ0114'));      // a direct issue leaves the row alone
  const c = S(withDirect);
  is('a direct issue also takes 100 off Left', a.left - c.left, 100);
  is('and also leaves Received where it was', c.recv, a.recv);
  is('both raise Issued', [b.outQty, c.outQty], [7730, 7730]);
}

console.log('\n--- the trap: writing Left back into the stored row ---');
{
  const s = S(freshLines());
  const reconciled = freshLines();
  reconciled[0].qty = s.left;                  // "make the database agree with the page"
  const r = S(reconciled);
  is('Left, computed again from the corrected row', r.left, -6050);
  is('Received, computed again from the corrected row', r.recv, 1580);
  is('so the correction loses this much of the Left it was fixing', s.left - r.left, 7420);
  is('it is not idempotent either - a third pass moves again',
     (() => { const t = freshLines(); t[0].qty = r.left; return S(t).left; })(), -13470);
}

console.log('\n--- a code that never arrived reads below zero, not nought ---');
{
  const owed = [direct(300, 'ZZ0121'), direct(200, 'ZZ0122')];
  const s = S(owed);
  is('Left is negative by what is owed inward', s.left, -500);
  is('Received is nought - none of it was ever booked in', s.recv, 0);
  is('Issued is all of it', s.outQty, 500);
  is('it is not clamped', s.left < 0, true);
}

console.log('\n--- the formulas are the ones in the file ---');
{
  /* belt and braces for the same assumption, read off the source: if
     either stops starting from the stored inQty, this fails loudly and
     names the migration that explains why that matters. */
  is('left is inQty less the direct issues',
     /s\.left\s*=\s*s\.inQty\s*-\s*s\.direct/.test(src), true);
  is('recv is inQty plus what went out, less the direct issues',
     /s\.recv\s*=\s*s\.inQty\s*\+\s*s\.outQty\s*-\s*s\.direct/.test(src), true);
  is('and the reason is written beside them',
     /RECEIVED,\s*ISSUED,\s*LEFT/.test(src), true);

  const M = path.join(__dirname, '..', '..', 'supabase', '088_wh_items_qty_meaning.sql');
  is('the schema says it too', fs.existsSync(M), true);
  const sql = fs.readFileSync(M, 'utf8');
  is('on the column the figure is stored in', /comment on column wh_items\.qty is/.test(sql), true);
  is('and on the table', /comment on table wh_items is/.test(sql), true);
  is('it changes no data', /^\s*(update|delete|insert|alter|drop)\b/im.test(sql), false);
}

console.log('\n--- the Find box and the Overview cannot answer differently ---');
{
  /* TWO SURFACES, ONE QUESTION. tools/warehouse/assist.js answers "how much
     10AWG is left" in the Find box; the Overview answers it in a tile. On
     25 December they disagreed - 8,790 against 1,370 - because assist.js had
     grown its own sum over wh_items.qty instead of asking stock(). It now
     takes the figure from stock() and nothing else, so the two are not merely
     consistent, they are the same number arriving in two places.

     This holds that. The SAME Map goes into both: the tile reads s.left, and
     the card is asked to print it. If anyone gives assist.js arithmetic of its
     own again, the card stops matching the tile and this fails. */
  const vm = require('vm');
  const A_SRC = fs.readFileSync(path.join(__dirname, '..', 'warehouse', 'assist.js'), 'utf8');
  const noop = () => {};
  const win = { document: { readyState: 'loading', addEventListener: noop,
                            documentElement: { classList: { toggle: noop, add: noop } } },
                addEventListener: noop };
  win.window = win;
  vm.runInNewContext(A_SRC, Object.assign(win, { location: { search: '' }, setTimeout, clearTimeout, console }));
  const ASSIST = win.WhAssist;
  is('assist.js is loadable on its own', typeof (ASSIST && ASSIST.answer), 'function');

  /* the rows the Find box indexes, alongside the lines the Overview groups */
  const L = freshLines();
  const map = runStock(L);
  const tile = map.get(CODE);
  const items = L.map(x => ({ id: x.id, code: x.code, name: x.name, cat: x.cat, uom: x.uom,
    qty: x.qty, sn: '', bin: x.loc || '', project: x.project, status: x.status,
    source: x.pending ? 'direct' : 'new', in_note: 'ZZ-GRN-1', in_date: '2026-10-01',
    out_note: x.status === 'out' ? 'ZZ-OBN-1' : null, out_date: x.status === 'out' ? '2026-11-01' : null,
    site_id: x.site || null, site_name: null }));
  const rows = { notes: [{ id: 'ZZ-GRN-1', kind: 'GRN', note_date: '2026-10-01', project: base.project },
                         { id: 'ZZ-OBN-1', kind: 'OBN', note_date: '2026-11-01', project: base.project }],
                 items: items, lines: [], materials: [], lookups: [], stock: map };
  const card = ASSIST.answer('how much ' + NAME + ' is left', rows);
  const flat = card.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const grouped = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  is('the Overview tile says this much is left', tile.left, 1370);
  is('and the Find box prints the same figure',
     new RegExp('\\b' + grouped(tile.left) + '\\b').test(flat), true);
  is('it does not print the stored row as the answer',
     new RegExp('\\b' + grouped(tile.inQty) + ' M left').test(flat), false);
  is('the card names Received as well', new RegExp('Received[^.]*' + grouped(tile.recv)).test(flat), true);
  is('and Issued', new RegExp('issued[^.]*' + grouped(tile.outQty)).test(flat), true);

  /* THE CARD HAS TO ADD UP. Received, issued and left on one card, agreeing
     with each other - the state that was wrong on 25 December printed 8,790
     in stock beside 7,630 issued against a 9,000 receipt, so a reader had the
     refutation in front of them. */
  is('received is left plus issued, on the card as in the tile',
     tile.left + tile.outQty, tile.recv);
  const got = flat.match(/Received ([\d,]+) M . issued ([\d,]+) M . left (-?[\d,]+) M/);
  is('the three figures are on the card', !!got, true);
  if (got) {
    const un = v => +String(v).replace(/,/g, '');
    is('and the three on the card add up', un(got[3]) + un(got[2]), un(got[1]));
    is('the card agrees with the tile, figure for figure',
       [un(got[1]), un(got[2]), un(got[3])], [tile.recv, tile.outQty, tile.left]);
  }

  /* THE TRAP, THROUGH THE FIND BOX. Writing the derived figure back into the
     stored row takes Left to -6,050; the card must follow the tile there too,
     rather than hiding it behind a cheerful number. */
  const poisoned = freshLines();
  poisoned[0].qty = 1370;
  const pmap = runStock(poisoned);
  const ptile = pmap.get(CODE);
  is('the tile goes to -6,050 when the row is corrected', ptile.left, -6050);
  const pitems = items.map(x => (x.status === 'in' ? Object.assign({}, x, { qty: 1370 }) : x));
  const pcard = ASSIST.answer('how much ' + NAME + ' is left',
    Object.assign({}, rows, { items: pitems, stock: pmap }));
  const pflat = pcard.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  is('and the Find box says so too', /-6,050/.test(pflat), true);
  is('and calls it owed inward rather than in stock', /[Oo]wed inward/.test(pflat), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
