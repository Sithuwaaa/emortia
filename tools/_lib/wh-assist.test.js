/* wh-assist.test.js - Warehouse AI, the Find box that answers questions.

     node tools/_lib/wh-assist.test.js

   WHAT IT GUARDS. tools/warehouse/assist.js answers "do we have RRU5909?",
   "where is <SN>", "what's on <reservation>" from the rows the page has
   already loaded. It finds things; it never makes an answer up. These
   assertions hold it to that on invented rows:

     - a material answer gives what is on the shelf, by project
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
let t = text(A.answer('do we have RRU5909?', rows));
ok('material: says it is in stock', /Yes, in stock/.test(t));
ok('material: counts the two on the shelf, not the issued one', /\b2 in stock\b/.test(t));
ok('material: splits by project', /Alpha 1/.test(t) && /Beta 1/.test(t));
ok('material: names the last issue', /OBN-0001/.test(t));

t = text(A.answer('RRU5909 stock in Beta', rows));
ok('material for one project counts only that project', /\b1 in stock\b/.test(t) && /Beta/.test(t));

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
t = text(A.answer('do we have a flux capacitor', rows));
ok('not in the warehouse: says so', /Nothing in the warehouse for/.test(t));
ok('not in the warehouse: invents no stock figure', !/in stock/i.test(t));

/* answers are escaped: a name with markup in it is shown, not run */
const evil = JSON.parse(JSON.stringify(rows));
evil.items[3].name = 'Jumper <img src=x onerror=alert(1)>';
const h = A.answer('22220002', evil);
ok('a name with markup in it is escaped', h.indexOf('<img') < 0 && h.indexOf('&lt;img') >= 0);

/* it only reads */
ok('assist.js makes no write call into db.js', !/DB\.(wh(Save|Insert|Update|Delete|Pin|Issue|Receive|Move)|save|insert|update|delete|upsert)\w*\s*\(/.test(src));
ok('assist.js reads through DB.whLoad', /DB\.whLoad\(/.test(src));

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
