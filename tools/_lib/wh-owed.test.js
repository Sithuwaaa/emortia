/* wh-owed.test.js - the codes that went out before they came in, as a list.

     node tools/_lib/wh-owed.test.js

   A material reads below zero when more of it left as direct issues than
   was ever booked in. That is not a fault in the figure - it is the figure
   working - but it is something somebody has to chase, and fifteen amber
   tiles found one at a time is not a list anybody works from.

   owedRows() is that list. What it has to get right:

     - only the negative ones, and every negative one;
     - worst first, so the top of the list is where to start;
     - how much of it HAS arrived since, which is the difference between
       "none of this ever came" and "most of it did";
     - how many notes and sites it went to, so it can be chased;
     - how many direct-issue rows nobody has marked received - a receipt
       still outstanding. Reconciling one must take it off that count
       WITHOUT changing how far down the code is, because marking the
       paperwork received is not the same as the material arriving.

   That last pair is the one worth a test: they look like the same fact
   and they are not.

   RESERVED IDENTIFIERS ONLY. The material codes and the ZZ01xx sites below
   are from the reserved synthetic ranges. (Writing the material placeholder
   out in full here is what identifiers.test.js reads as a reservation
   number, so it is left described rather than spelled.) */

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

const run = lines => new Function('lines',
  'const inProj = L => true; const mins = {};\n'
  + grab(/function stock\(\)\{[\s\S]*?\n\}/) + '\n'
  + grab(/function owedRows\(\)\{[\s\S]*?\n\}/) + '\n'
  + 'return owedRows();')(lines);

let nextId = 1;
const row = (code, name, qty, kind, site) => ({
  id: nextId++, code, name, cat: 'Cables', uom: 'M', project: 'ZZ Synth D2',
  drum: null, party: null, qty,
  status: kind === 'in' ? 'in' : 'out',
  source: kind === 'direct' ? 'pending' : 'new',
  pending: kind === 'direct',
  site: site || '', outTicket: kind === 'in' ? '' : 'ZZ-OBS-' + (900 + nextId),
  reconciled: ''
});

const A = '1000000111', B = '1000000222', C = '1000000333';

console.log('--- only the negative ones, worst first ---');
{
  const lines = [
    /* A: nothing ever arrived, 500 gone                  -> -500 */
    row(A, 'ZZ CABLE A', 300, 'direct', 'ZZ0101'),
    row(A, 'ZZ CABLE A', 200, 'direct', 'ZZ0102'),
    /* B: 100 arrived, 1,200 gone                         -> -1,100 */
    row(B, 'ZZ CABLE B', 100, 'in'),
    row(B, 'ZZ CABLE B', 1200, 'direct', 'ZZ0103'),
    /* C: 900 arrived, 400 gone the ordinary way          -> +500, healthy */
    row(C, 'ZZ CABLE C', 500, 'in'),
    row(C, 'ZZ CABLE C', 400, 'ordinary', 'ZZ0104'),
  ];
  const O = run(lines);
  is('two of the three are owed inward', O.map(o => o.code), [B, A]);
  is('the worst is first', O[0].short, 1100);
  is('and the other is second', O[1].short, 500);
  is('the healthy code is not in the list', O.some(o => o.code === C), false);

  is('B has had some of it', O[0].recv, 100);
  is('and this much was issued', O[0].issued, 1200);
  is('A has had none of it', O[1].recv, 0);
  is('which is what separates the two', [O[0].recv > 0, O[1].recv > 0], [true, false]);

  is('A went out on two notes', O[1].notes, 2);
  is('to two sites', O[1].sites, 2);
  is('both rows are receipts nobody has marked', O[1].openRows, 2);
  is('for this much', O[1].openQty, 500);
}

console.log('--- the ordinary issue is not an unreceipted one ---');
{
  const lines = [
    row(B, 'ZZ CABLE B', 100, 'in'),
    row(B, 'ZZ CABLE B', 60, 'ordinary', 'ZZ0103'),   // drew the row down
    row(B, 'ZZ CABLE B', 900, 'direct', 'ZZ0105'),
  ];
  const O = run(lines);
  is('still one code owed', O.length, 1);
  is('and only the direct row is an open receipt', O[0].openRows, 1);
  is('for its quantity alone', O[0].openQty, 900);
  is('while both notes count as notes', O[0].notes, 2);
}

console.log('--- marking a receipt is not the same as the material arriving ---');
{
  const mk = () => [
    row(A, 'ZZ CABLE A', 300, 'direct', 'ZZ0101'),
    row(A, 'ZZ CABLE A', 200, 'direct', 'ZZ0102'),
  ];
  const before = run(mk())[0];

  const marked = mk();
  marked[0].reconciled = '2026-12-23T00:00:00Z';     // somebody ticked the paperwork
  const after = run(marked)[0];

  is('one fewer receipt outstanding', [before.openRows, after.openRows], [2, 1]);
  is('and the outstanding quantity falls with it', [before.openQty, after.openQty], [500, 200]);
  is('but the code is exactly as far down as it was', after.short, before.short);
  is('and still owed inward', after.short, 500);

  const all = mk();
  all.forEach(L => { L.reconciled = '2026-12-23T00:00:00Z'; });
  const done = run(all)[0];
  is('with every receipt marked, none are outstanding', done.openRows, 0);
  is('and the material is still owed', done.short, 500);
}

console.log('--- nothing owed is an empty list, not a zero row ---');
{
  const O = run([row(C, 'ZZ CABLE C', 500, 'in'), row(C, 'ZZ CABLE C', 500, 'ordinary', 'ZZ0104')]);
  is('a code drawn exactly to nought is not owed inward', O.length, 0);
}

console.log('--- it is wired to the page ---');
{
  const ov = grab(/function renderOv\(\)\{[\s\S]*?\n\}/);
  is('the Overview asks for the list', /const owed=owedRows\(\)/.test(ov), true);
  is('the tile shows how many', /#kOw'\)\.textContent=owed\.length/.test(ov), true);
  is('the panel is filled from the same rows', /#owList'\)\.innerHTML=owed\.map\(owedLi\)/.test(ov), true);
  is('and the tile opens the full list', /function showOwed\(\)/.test(src), true);
  is('a row opens the notes that took it', /onclick="closeSheet\(\);showIssued/.test(src), true);

  const H = fs.readFileSync(path.join(__dirname, '..', 'warehouse', 'index.html'), 'utf8');
  is('the tile is on the Overview', /id="kOwTile"[^>]*onclick="showOwed\(\)"/.test(H), true);
  is('the panel is too', /id="owList"/.test(H), true);
  is('the seventh tile has a declared colour', /\.kpis \.kpi:nth-child\(7\)\{--kc:/.test(H), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
