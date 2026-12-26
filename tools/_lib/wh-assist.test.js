/* wh-assist.test.js - Warehouse AI, the Find box that answers questions.

     node tools/_lib/wh-assist.test.js

   WHAT IT GUARDS. tools/warehouse/assist.js answers "do we have RRU5909?",
   "where is <SN>", "what's on <reservation>" from the rows the page has
   already loaded. It finds things; it never makes an answer up. These
   assertions hold it to that on invented rows:

     - a material answer gives LEFT as stock() derives it, never a sum of
       wh_items.qty taken here (that read 8,790 for a code holding 1,370)
     - received, issued and left on one card agree with each other
     - the narrowest material the question names is the one answered
     - "what is owed inward" reaches the codes whose Left is below zero
     - a material asked for one project counts only that project
     - a serial number answer says in or out, the bin, the note
     - a serial number given by its last digits still finds it
     - a reservation answer lists the notes that carry it
     - something that is not in the warehouse is said to be not found,
       and no stock figure is invented for it
     - it only reads: the file has no write call into db.js

   It runs the real file. The page is not loaded - a few stand-ins for
   window and document are enough, because answer() is plain data in,
   HTML out. Every code, SN, site and note number below is invented. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.join(__dirname, '..', 'warehouse', 'assist.js');
const src = fs.readFileSync(FILE, 'utf8');

let pass = 0, fail = 0;
function ok(what, cond) { if (cond) pass++; else { fail++; console.log('FAIL ' + what); } }

/* the page is not there: the file waits for DOMContentLoaded and never gets it */
const noop = () => {};
const doc = { readyState: 'loading', addEventListener: noop, documentElement: { classList: { toggle: noop, add: noop } } };
const win = { document: doc, addEventListener: noop };
win.window = win;
vm.runInNewContext(src, Object.assign(win, { location: { search: '' }, setTimeout, clearTimeout, console }));
const A = win.WhAssist;
ok('assist.js sets up WhAssist', !!A && typeof A.answer === 'function');

/* THE FIGURES COME FROM warehouse.js, SO THE TEST TAKES THEM FROM THERE TOO.
   Both the row->lines mapping and stock() are lifted out of the shipped file
   by name: nothing here recomputes Left, because a test that recomputed it
   would pass just as happily against a second wrong answer. */
const WSRC = fs.readFileSync(path.join(__dirname, '..', 'warehouse', 'warehouse.js'), 'utf8');
function lift(re, what) {
  const m = WSRC.match(re);
  if (!m) throw new Error('could not lift ' + what + ' from warehouse.js');
  return m[0];
}
const toLines = new Function('d', 'let lines;\n' +
  lift(/lines=d\.items\.map\(r=>\(\{[\s\S]*?\)\);/, 'the fromDB row mapping') + '\nreturn lines;');
const runStock = new Function('lines', 'mins', 'proj',
  'const inProj = L => !proj || L.project===proj;\n' +
  lift(/function stock\(\)\{[\s\S]*?\n\}/, 'stock()') + '\nreturn stock();');
const withStock = r => Object.assign({}, r, { stock: runStock(toLines(r), {}, '') });
const un = v => +String(v).replace(/,/g, '');
/* received, issued and left as the card prints them */
const figures = h => {
  const m = text(h).match(/Received ([\d,]+) ?\S* ?. issued ([\d,]+) ?\S* ?. left (-?[\d,]+)/);
  return m ? { recv: un(m[1]), out: un(m[2]), left: un(m[3]) } : null;
};

const rows = {
  notes: [
    { id: 'GRN-0001', kind: 'GRN', note_date: '2026-10-06', project: 'Alpha', reservation_no: 'RSV-9000001', party: 'Vendor X', receiver: 'Kamal Test' },
    { id: 'OBN-0001', kind: 'OBN', note_date: '2026-10-20', project: 'Alpha', site_id: 'TST0001', site_name: 'Test Hill', reservation_no: 'RSV-9000002', receiver: 'Nimal Test', issued_by: 'Sithara' }
  ],
  items: [
    { id: 1, code: '11110001', name: 'RRU5909 2100/1800MHz', cat: 'Radio', uom: 'pcs', qty: 1, sn: '2102999911112222P1001', bin: 'A-01', project: 'Alpha', status: 'in', in_note: 'GRN-0001', in_date: '2026-10-06' },
    { id: 2, code: '11110001', name: 'RRU5909 2100/1800MHz', cat: 'Radio', uom: 'pcs', qty: 1, sn: '2102999911113333P1002', bin: 'A-02', project: 'Beta', status: 'in', in_note: 'GRN-0001', in_date: '2026-10-06' },
    { id: 3, code: '11110001', name: 'RRU5909 2100/1800MHz', cat: 'Radio', uom: 'pcs', qty: 1, sn: '2102999911114444P1003', bin: 'A-01', project: 'Alpha', status: 'out', in_note: 'GRN-0001', in_date: '2026-10-06', out_note: 'OBN-0001', out_date: '2026-10-20', site_id: 'TST0001', site_name: 'Test Hill' },
    { id: 4, code: '22220002', name: 'RF jumper 1/2" 3m', cat: 'Jumper', uom: 'pcs', qty: 40, bin: 'D-01', project: 'Alpha', status: 'in', in_note: 'GRN-0001', in_date: '2026-10-06' }
  ],
  lines: [
    { note_id: 'GRN-0001', item_id: 1, qty: 1 }, { note_id: 'GRN-0001', item_id: 2, qty: 1 }, { note_id: 'GRN-0001', item_id: 3, qty: 1 },
    { note_id: 'GRN-0001', item_id: 4, qty: 40 }, { note_id: 'OBN-0001', item_id: 3, qty: 1 }
  ],
  lookups: [{ kind: 'project', name: 'Alpha' }, { kind: 'project', name: 'Beta' }]
};
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/* a material: two in stock (one Alpha, one Beta), one issued */
const R = withStock(rows);
let raw = A.answer('do we have RRU5909?', R);
let t = text(raw);
ok('material: says it is in stock', /In stock/.test(t));
ok('material: Left is the derived figure', /\b2 left\b/.test(t));
ok('material: splits by project', /Alpha 1/.test(t) && /Beta 1/.test(t));
ok('material: names the last issue', /OBN-0001/.test(t));

/* THE CARD ADDS UP. The state this replaced headed a card 8,790 in stock and
   then said 7,630 issued against a 9,000 receipt - the refutation printed
   beside the claim. received = left + issued, or the card is wrong on its face. */
const f = figures(raw);
ok('material: received, issued and left are all on the card', !!f);
ok('material: and they add up', !!f && f.left + f.out === f.recv);
ok('material: the stored sum is not offered as the answer', !/\b3 left\b/.test(t));

t = text(A.answer('RRU5909 stock in Beta', R));
ok('a named project gets its share, not a second headline figure',
   /Beta/.test(t) && /holds 1\b/.test(t) && /whole warehouse/.test(t));

/* a serial number, out on a site */
t = text(A.answer('where is 2102999911114444P1003', rows));
ok('serial: issued out', /Issued out/.test(t));
ok('serial: to which site', /TST0001/.test(t));
ok('serial: who received it, from the note', /Nimal Test/.test(t));

/* a serial number, in, given by its last digits */
t = text(A.answer('P1001', rows));
ok('serial by its last digits is found', /2102999911112222P1001/.test(t));
ok('serial: in the warehouse, with its bin', /In the warehouse/.test(t) && /A-01/.test(t));

/* a reservation */
t = text(A.answer("what's on RSV-9000002", rows));
ok('reservation: names it', /RSV-9000002/.test(t));
ok('reservation: lists the note that carries it', /OBN-0001/.test(t));

/* something that is not there */
t = text(A.answer('do we have a flux capacitor', R));
ok('not in the warehouse: says so', /Nothing here matched/.test(t));
ok('not in the warehouse: invents no stock figure', !/\bleft\b.*\d|\d.*\bin stock\b/i.test(t));
/* NAMING THE LIMIT, not only the menu. Listing what it handles and stopping
   there lets a question it has no concept of read as one whose answer is
   "none" - which is how "what is owed inward" came back empty while fifteen
   codes were negative. */
ok('not found: says it matches words rather than understanding the question',
   /does not understand the question/.test(t));
ok('not found: says finding nothing is not the same as there being none',
   /not the same as there being none/.test(t));
ok('not found: names things outside it', /cost or price/.test(t));

/* THE NARROWEST MATERIAL THE QUESTION NAMES. Two codes share the word
   "jumper" here; only one is an RRU. Asking for the RRU must not append the
   jumper underneath it, which is how "how much 10AWG cable" came back with
   all three cables. */
{
  const many = JSON.parse(JSON.stringify(rows));
  many.items.push({ id: 9, code: '33330003', name: 'RF jumper 7/8" 10m', cat: 'Jumper',
    uom: 'pcs', qty: 7, bin: 'D-02', project: 'Alpha', status: 'in', in_note: 'GRN-0001', in_date: '2026-10-06' });
  const M = withStock(many);
  const broad = text(A.answer('jumper', M));
  ok('a word matching two materials answers for both', /RF jumper 1\/2/.test(broad) && /RF jumper 7\/8/.test(broad));
  /* the narrowing word has to survive the tokeniser: 7/8 squashes to '78', two
     characters, which the three-character floor drops - so the question would
     name nothing narrower than 'jumper' and both are right to come back. */
  const narrow = text(A.answer('how much 10m jumper', M));
  ok('a question naming one of them answers only that one',
     /RF jumper 7\/8/.test(narrow) && !/RF jumper 1\/2/.test(narrow));
}

/* OWED INWARD: a code issued beyond what was ever booked in. There was no
   owed, inward, short or negative anywhere in assist.js, so the question fell
   through to "nothing matched" - which reads as nothing being owed. */
{
  const over = JSON.parse(JSON.stringify(rows));
  over.items.push({ id: 10, code: '44440004', name: 'ZZ synthetic widget', cat: 'Radio',
    uom: 'pcs', qty: 5, project: 'Alpha', status: 'out', source: 'direct',
    out_note: 'OBN-0001', out_date: '2026-10-20', site_id: 'TST0001' });
  const O = withStock(over);
  ok('the row makes that code owe inward', O.stock.get('44440004').left === -5);
  const owed = text(A.answer('what is owed inward', O));
  ok('owed inward: the question reaches an answer at all', !/Nothing here matched/.test(owed));
  ok('owed inward: names the code that is short', /ZZ synthetic widget/.test(owed));
  ok('owed inward: gives the shortfall', /-5\b/.test(owed));
  ok('owed inward: counts only the codes below zero', /\b1 code\b/.test(owed));
  const shortfall = text(A.answer('anything outstanding?', O));
  ok('owed inward: other wordings reach it too', /ZZ synthetic widget/.test(shortfall));
}

/* answers are escaped: a name with markup in it is shown, not run */
const evil = JSON.parse(JSON.stringify(rows));
evil.items[3].name = 'Jumper <img src=x onerror=alert(1)>';
const h = A.answer('22220002', withStock(evil));
ok('a name with markup in it is escaped', h.indexOf('<img') < 0 && h.indexOf('&lt;img') >= 0);

/* it only reads */
ok('assist.js makes no write call into db.js', !/DB\.(wh(Save|Insert|Update|Delete|Pin|Issue|Receive|Move)|save|insert|update|delete|upsert)\w*\s*\(/.test(src));
ok('assist.js reads through DB.whLoad', /DB\.whLoad\(/.test(src));

/* IT MUST NOT GROW A SECOND ANSWER AGAIN. The figures come from stock() and
   nowhere else; qtyOf over wh_items.qty is what read 8,790 for a code holding
   1,370, and the Find box and the Overview parted company for a day over it. */
ok('the figures come from stock()', /function stockOf\(d, code\)/.test(src) && /typeof stock === 'function'/.test(src));
ok('and the material card takes Left from it', /var left = num\(s\.left\)/.test(src));
ok('nothing here sums wh_items.qty for a stock figure',
   !/qtyOf\(\s*(inn|out|pool|all)/.test(src));
/* and the adder itself is gone, not merely unused. It survived the fix that
   stopped it being called, which is how a second derivation gets rebuilt: the
   next person needing a total finds a function that already does one. */
ok('qtyOf is not in the file at all', !/\bqtyOf\b/.test(src));

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
